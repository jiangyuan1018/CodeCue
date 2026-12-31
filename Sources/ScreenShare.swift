import AppKit
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers
import VideoToolbox

@MainActor
final class ScreenShare {
    var onFrame: ((String, Int, Int) -> Void)?
    var onEnd: ((String?) -> Void)?

    private var input: ScreenInput?
    private var stream: SCStream?
    private var latest: String?
    private var clock: Task<Void, Never>?
    private var observers = [NSObjectProtocol]()

    func pick() {
        if input != nil && stream == nil { return }
        stop()
        // A new observer per picker presentation also identifies late callbacks
        // with no stream, e.g. a selection delivered after the call ended.
        let input = ScreenInput { [weak self] sender, source, event in
            guard let self, sender === self.input, source === self.stream else { return }
            switch event {
            case .selection(let filter):
                guard source == nil else { return self.end(nil) }
                self.start(filter, input: sender)
            case .frame(let jpeg):
                self.receive(jpeg)
            case .ended(let reason):
                self.end(reason)
            }
        }
        self.input = input
        var config = SCContentSharingPickerConfiguration()
        config.allowedPickerModes = [.singleWindow, .singleDisplay]
        config.allowsChangingSelectedContent = false
        let picker = SCContentSharingPicker.shared
        picker.defaultConfiguration = config
        picker.maximumStreamCount = 1
        picker.add(input)
        picker.isActive = true
        picker.present()
    }

    func stop() {
        clock?.cancel()
        clock = nil
        latest = nil
        guard let previous = input else { return }
        input = nil
        for token in observers { NSWorkspace.shared.notificationCenter.removeObserver(token) }
        observers.removeAll()
        if let stream {
            self.stream = nil
            try? stream.removeStreamOutput(previous, type: .screen)
            stream.stopCapture(completionHandler: nil)
        }
        let picker = SCContentSharingPicker.shared
        picker.remove(previous)
        picker.isActive = false
    }

    private func end(_ reason: String?) {
        stop()
        onEnd?(reason)
    }

    private func start(_ filter: SCContentFilter, input: ScreenInput) {
        guard filter.style == .window || filter.style == .display else {
            return end("请选择一个窗口或一块屏幕。")
        }
        let stream = SCStream(filter: filter, configuration: ScreenInput.configuration(), delegate: input)
        self.stream = stream
        do {
            try stream.addStreamOutput(input, type: .screen, sampleHandlerQueue: input.queue)
        } catch {
            return end("无法读取共享画面。\(error.localizedDescription)")
        }
        // Stop before sleep or a login session switch, even if the stream
        // temporarily stops delivering status updates.
        let names = [NSWorkspace.screensDidSleepNotification, NSWorkspace.willSleepNotification,
                     NSWorkspace.sessionDidResignActiveNotification]
        let suspend: @MainActor () -> Void = { [weak self] in
            if self?.stream === stream { self?.end(nil) }
        }
        observers = names.map { name in
            NSWorkspace.shared.notificationCenter.addObserver(forName: name, object: nil, queue: .main) { _ in
                MainActor.assumeIsolated { suspend() }
            }
        }
        Task { [weak self] in
            guard self?.stream === stream else { return }
            do {
                try await stream.startCapture()
                // stop() can race a pending start before macOS accepts stopCapture.
                if self?.stream !== stream { try? await stream.stopCapture() }
            } catch {
                if self?.stream === stream { self?.end(ScreenInput.reason(error)) }
            }
        }
        clock = Task { [weak self] in
            try? await Task.sleep(for: .seconds(10))
            if !Task.isCancelled { self?.end("未收到共享画面，请重新选择窗口或屏幕。") }
        }
    }

    private func receive(_ jpeg: String) {
        let first = latest == nil
        latest = jpeg
        guard first else { return }
        // A static window might produce no new samples. Reuse only the encoded
        // JPEG, never a ScreenCaptureKit surface, until this share ends.
        clock?.cancel()
        clock = Task { [weak self] in
            while !Task.isCancelled, let jpeg = self?.latest {
                self?.onFrame?(jpeg, ScreenJPEG.width, ScreenJPEG.height)
                try? await Task.sleep(for: .seconds(1))
            }
        }
    }
}

private final class ScreenInput: NSObject, SCContentSharingPickerObserver, SCStreamDelegate, SCStreamOutput {
    enum Event {
        case selection(SCContentFilter)
        case frame(String)
        case ended(String?)
    }

    let queue = DispatchQueue(label: "app.codecue.screen", qos: .userInitiated, autoreleaseFrequency: .workItem)
    private let encoder = ScreenJPEG()
    // Accessed only on the serial sample queue. macOS can report .suspended
    // before the first real frame. The startup timeout still bounds that wait.
    private var deliveredFrame = false
    private let notify: @MainActor (ScreenInput, SCStream?, Event) -> Void

    init(_ notify: @escaping @MainActor (ScreenInput, SCStream?, Event) -> Void) {
        self.notify = notify
    }

    static func configuration() -> SCStreamConfiguration {
        // MiniCPM expects stable video dimensions even when the user resizes a window.
        let config = SCStreamConfiguration()
        config.width = ScreenJPEG.width
        config.height = ScreenJPEG.height
        config.scalesToFit = true
        config.preservesAspectRatio = true
        config.backgroundColor = .black
        config.ignoreShadowsSingleWindow = true
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.colorSpaceName = CGColorSpace.sRGB
        config.minimumFrameInterval = CMTime(value: 1, timescale: 1)
        config.queueDepth = 3
        config.capturesAudio = false
        if #available(macOS 15.0, *) { config.captureMicrophone = false }
        return config
    }

    private func send(_ event: Event, from stream: SCStream? = nil) {
        DispatchQueue.main.async { self.notify(self, stream, event) }
    }

    func contentSharingPicker(_ picker: SCContentSharingPicker, didUpdateWith filter: SCContentFilter,
                              for stream: SCStream?) {
        send(.selection(filter), from: stream)
    }

    func contentSharingPicker(_ picker: SCContentSharingPicker, didCancelFor stream: SCStream?) {
        send(.ended(nil), from: stream)
    }

    func contentSharingPickerStartDidFailWithError(_ error: Error) {
        send(.ended("无法打开共享选择器。\(error.localizedDescription)"))
    }

    static func reason(_ error: Error) -> String? {
        if let error = error as? SCStreamError,
           error.code == .userStopped || error.code == .userDeclined { return nil }
        return "屏幕共享已中断。\(error.localizedDescription)"
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        send(.ended(Self.reason(error)), from: stream)
    }

    @available(macOS 15.2, *)
    func streamDidBecomeInactive(_ stream: SCStream) {
        send(.ended(nil), from: stream)
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen else { return }
        guard sample.isValid,
              let info = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
                as? [[SCStreamFrameInfo: Any]],
              let value = info.first?[.status] as? Int, let status = SCFrameStatus(rawValue: value) else {
            return send(.ended("共享画面已失效。"), from: stream)
        }
        switch status {
        case .idle: return
        case .started, .complete:
            if status == .started && sample.imageBuffer == nil { return }
            guard let buffer = sample.imageBuffer, let jpeg = encoder.encode(buffer) else {
                return send(.ended("无法编码共享画面。"), from: stream)
            }
            deliveredFrame = true
            send(.frame(jpeg), from: stream)
        case .stopped: send(.ended(nil), from: stream)
        case .suspended, .blank:
            if deliveredFrame { send(.ended("共享画面不可用，已停止共享。"), from: stream) }
        @unknown default: send(.ended("共享画面已失效。"), from: stream)
        }
    }
}

struct ScreenJPEG {
    static let width = 1280, height = 800

    func encode(_ buffer: CVPixelBuffer) -> String? {
        var image: CGImage?
        guard VTCreateCGImageFromCVPixelBuffer(buffer, options: nil, imageOut: &image) == noErr,
              let image else { return nil }
        return encode(image)
    }

    func encode(_ image: CGImage) -> String? {
        let data = NSMutableData()
        guard image.width == Self.width, image.height == Self.height,
              let output = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil)
        else { return nil }
        CGImageDestinationAddImage(output, image, [kCGImageDestinationLossyCompressionQuality: 0.82] as CFDictionary)
        guard CGImageDestinationFinalize(output) else { return nil }
        return data.base64EncodedString()
    }
}
