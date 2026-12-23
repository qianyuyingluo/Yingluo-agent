import {chromium} from 'playwright'
import {readFileSync, writeFileSync} from 'node:fs'
const browser=await chromium.launch({channel:'msedge'})
try{
 const sizes=[16,24,32,48,64,128,256]
 const page=await browser.newPage()
 const svg=readFileSync('public/logo.svg').toString('base64')
 await page.setContent('<style>body{margin:0}img{width:100%;display:block}</style><img src="data:image/svg+xml;base64,'+svg+'">')
 const header=Buffer.alloc(6+16*sizes.length)
 header.writeUInt16LE(1,2)
 header.writeUInt16LE(sizes.length,4)
 const images=[]
 let offset=header.length
 for(const [i,size] of sizes.entries()){
  await page.setViewportSize({width:size,height:size})
  const png=await page.screenshot({omitBackground:true})
  const pos=6+16*i
  header[pos]=header[pos+1]=size%256
  header.writeUInt16LE(1,pos+4)
  header.writeUInt16LE(32,pos+6)
  header.writeUInt32LE(png.length,pos+8)
  header.writeUInt32LE(offset,pos+12)
  offset+=png.length
  images.push(png)
 }
 writeFileSync(process.argv[2],Buffer.concat([header,...images]))
}finally{await browser.close()}
