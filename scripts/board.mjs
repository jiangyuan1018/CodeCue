import {readFileSync,writeFileSync} from 'node:fs'
const read=name=>readFileSync(new URL('../Web/'+name,import.meta.url),'utf8')
const files={CSS:read('board.css')+'\n'+read('controls.css')+'\n'+read('picker.css'),ICONS:read('icons.js'),SCRIPT:read('controls.js')+'\n'+read('picker.js')+'\n'+read('app.js')}
const page=read('index.in').replace(/@@(CSS|ICONS|SCRIPT)@@/g,(_,k)=>files[k])
writeFileSync(process.argv[2],page)
