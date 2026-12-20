const el=<T extends HTMLElement=HTMLElement>(s:string)=>document.querySelector<T>(s)!
const app=el('#app'), modal=el<HTMLDialogElement>('dialog'), root=document.documentElement
function read<T>(key:string,fallback:T):T{try{return JSON.parse(localStorage.getItem('ssc.'+key)??'null')??fallback}catch{return fallback}}
function write(key:string,value:unknown){try{localStorage.setItem('ssc.'+key,JSON.stringify(value))}catch{say(t('Нет места в браузере для сохранения','Browser storage is full'))}}
let ru=read('ru',!navigator.language.startsWith('en')), dark=read('dark',true), grid=read('grid',true)
const t=(a:string,b:string)=>ru?a:b
const h=(s:unknown)=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&#39;")
const icon=(n:string)=>`<svg class="icon" aria-hidden="true"><use href="#i-${n}"/></svg>`
const btn=(a:string,n:string,title:string,cls='')=>`<button type="button" class="square ${cls}" data-a="${a}" title="${h(title)}" aria-label="${h(title)}">${icon(n)}</button>`
let toastTimer=0
function say(msg:string){let e=el('#toast');e.textContent=msg;e.hidden=false;clearTimeout(toastTimer);toastTimer=window.setTimeout(()=>e.hidden=true,5500)}
const fail=(s:string):never=>{throw Error(s)}
const errorText=(e:unknown)=>e instanceof TypeError?t('Сервис недоступен. Проверьте соединение и ссылку.','Service unavailable. Check your connection and link.'):String((e as Error).message||e)
const norm=(s:string)=>s.normalize('NFC').toLowerCase()
function path(s:string){
 const p=s.trim().replaceAll('\\','/').replace(/^(\.\/)+/,'')
 if(!p||/^[a-z]+:|^\/|[\x00-\x1f]/i.test(p)||p.split('/').some(v=>!v||v==='..'||v==='.'))return ''
 return p
}
const folder=(s:string)=>s.slice(0,s.lastIndexOf('/')+1)
const leaf=(s:string)=>s.split('/').pop()!
const enc=(s:string)=>s.split('/').map(encodeURIComponent).join('/')
const isIA=(url:string)=>/(^|\.)archive\.org$/.test(new URL(url).hostname)
const isYD=(url:string)=>/^(disk(\.360)?\.yandex\.(ru|com|by|kz|com\.tr)|yadi\.sk)$/.test(new URL(url).hostname)
const source=(url:string)=>isIA(url)?'Internet Archive':isYD(url)?t('Яндекс Диск','Yandex Disk'):t('Прямая ссылка','Direct link')
const noXml=()=>t('Не найден gamelist.xml. Откройте ссылку на папку системы или сборник.','No gamelist.xml found. Try the system folder or collection link.')
type Candidate={url:string,xml:string,zip:string,remoteZip?:boolean,localFile?:File}
type Item={name:string,path:string,type:string,size?:number,md5?:string}
type Game={size?:number,name:string,path:string,genre:string,year:string,players:string,cover:string,node:Element,mark:string}
type Saved=Candidate & {title:string,count:number,stamp:number,changes:number,removed?:number}
let saved=read<Saved[]>('saved',[]), controller=new AbortController()
function fresh(){controller.abort();controller=new AbortController();return controller.signal}
async function request(url:string,signal:AbortSignal){
 const res=await fetch(url,{signal,credentials:'omit',referrerPolicy:'no-referrer'})
 if(!res.ok)fail('HTTP '+res.status+' · '+(res.status===404?t('Файл или папка не найдены','File or folder not found'):t('Не удалось получить данные','Request failed')))
 return res
}
async function textFile(url:string,signal:AbortSignal,max=64*1024*1024){
 const r=await request(url,signal)
 if(Number(r.headers.get('content-length'))>max){await r.body?.cancel();fail(t('Слишком большой файл','File too large'))}
 const buf=await r.arrayBuffer()
 if(buf.byteLength>max)fail(t('Слишком большой файл','File too large'))
 return new TextDecoder().decode(buf)
}
const api='https://cloud-api.yandex.net/v1/disk/public/resources'
const MiB=1048576
const zipBad=()=>fail(t('Повреждённый или неподдерживаемый ZIP','Invalid or unsupported ZIP'))
const zipRange=()=>fail(t('Хостинг не разрешает читать ZIP по частям (CORS / HTTP Range).','The host does not allow ZIP range requests (CORS / HTTP Range).'))
const zipSize=()=>fail(t('Не удалось определить размер ZIP. Хостинг должен отдавать Content-Length или открывать Content-Range.','ZIP size unavailable. The host must provide Content-Length or expose Content-Range.'))
const dv=(b:Uint8Array)=>new DataView(b.buffer,b.byteOffset,b.byteLength)
const u16=(v:DataView,i:number)=>v.getUint16(i,true)
const u32=(v:DataView,i:number)=>v.getUint32(i,true)
function u64(v:DataView,i:number){
 const n=Number(v.getBigUint64(i,true))
 if(!Number.isSafeInteger(n))zipBad()
 return n
}
const zipCrc=Uint32Array.from({length:256},(_,i)=>{
 for(let b=0;b<8;b++)i=(i>>>1)^((i&1)?0xedb88320:0)
 return i>>>0
})
type ZipMember=Item & {size:number,packed:number,offset:number,method:number,flags:number,crc:number}
function zipMime(name:string){
 const types:Record<string,string>={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp',avif:'image/avif',bmp:'image/bmp',svg:'image/svg+xml',mp4:'video/mp4',m4v:'video/mp4',webm:'video/webm',ogv:'video/ogg',mov:'video/quicktime',pdf:'application/pdf',txt:'text/plain'}
 return types[name.split('.').at(-1)?.toLowerCase()||'']||'application/octet-stream'
}
async function zipFetch(url:string,signal:AbortSignal,options:RequestInit={}){
 try{return await fetch(url,{...options,signal,credentials:'omit',referrerPolicy:'no-referrer'})}
 catch(e){signal.throwIfAborted();return zipRange()}
}
function totalOf(response:Response){
 const size=Number(response.headers.get('Content-Range')?.match(/^bytes \d+-\d+\/(\d+)$/i)?.[1])
 return Number.isSafeInteger(size)&&size>0?size:0
}
async function directSize(url:string,signal:AbortSignal){
 try{
  const head=await zipFetch(url,signal,{method:'HEAD'})
  const size=Number(head.headers.get('Content-Length'))
  if(head.ok&&Number.isSafeInteger(size)&&size>0)return size
 }catch{signal.throwIfAborted()}
 const r=await zipFetch(url,signal,{headers:{Range:'bytes=0-0'}})
 await r.body?.cancel()
 if(r.status!==206)zipRange()
 return totalOf(r)||zipSize()
}
// Read only the ZIP index and requested members; never fall back to a full GET.
class RemoteZip{
 entries=new Map<string,ZipMember>()
 private normalized=new Map<string,ZipMember>()
 constructor(readonly size:number,private endpoint?:((signal:AbortSignal)=>Promise<string>)|undefined,private localFile?:File){}
 private async span(offset:number,length:number,signal:AbortSignal){
  if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(length)||offset<0||length<1||length>this.size-offset)zipBad()
  signal.throwIfAborted()
  if(this.localFile)return this.localFile.slice(offset,offset+length).stream()
  const finish=offset+length-1
  const r=await zipFetch(await this.endpoint!(signal),signal,{headers:{Range:'bytes='+offset+'-'+finish}})
  const cr=r.headers.get('Content-Range'), len=r.headers.get('Content-Length')
  if(r.status!==206){await r.body?.cancel();return zipRange()}
  if(!r.body||(cr!==null&&cr!==`bytes ${offset}-${finish}/${this.size}`)||(len!==null&&Number(len)!==length)){await r.body?.cancel();return zipBad()}
  let count=0
  return r.body.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({
   transform(chunk,ctl){signal.throwIfAborted();count+=chunk.byteLength;if(count>length)zipBad();ctl.enqueue(chunk)},
   flush(){if(count!==length)zipBad()}
  }))
 }
 private async bytes(start:number,length:number,signal:AbortSignal){
  const bytes=new Uint8Array(await new Response(await this.span(start,length,signal)).arrayBuffer())
  signal.throwIfAborted();return bytes
 }
 async index(signal:AbortSignal){
  if(this.size<22)zipBad()
  // Common ZIPs have no lengthy comment. Probe a small tail before requesting the full EOCD window.
  let length=Math.min(this.size,4096), start=this.size-length, tail=dv(await this.bytes(start,length,signal))
  const endRecord=(v:DataView)=>{
   for(let p=v.byteLength-22;p>=0;p--)if(u32(v,p)===0x06054b50&&p+22+u16(v,p+20)===v.byteLength)return p
   return -1
  }
  let end=endRecord(tail)
  if(end<0&&length<this.size){
   length=Math.min(this.size,65557);start=this.size-length;tail=dv(await this.bytes(start,length,signal));end=endRecord(tail)
  }
  if(end<0||u16(tail,end+4)||u16(tail,end+6)||u16(tail,end+8)!==u16(tail,end+10))zipBad()
  let count=u16(tail,end+10), bytes=u32(tail,end+12), offset=u32(tail,end+16), boundary=start+end
  if(count===65535||bytes===0xffffffff||offset===0xffffffff){
   const locate=dv(await this.bytes(boundary-20,20,signal))
   if(u32(locate,0)!==0x07064b50||u32(locate,4)!==0||u32(locate,16)!==1)zipBad()
   boundary=u64(locate,8)
   const z=dv(await this.bytes(boundary,56,signal))
   if(u32(z,0)!==0x06064b50||u64(z,4)<44||u32(z,16)||u32(z,20)||u64(z,24)!==u64(z,32))zipBad()
   count=u64(z,32);bytes=u64(z,40);offset=u64(z,48)
  }
  if(!count&&!bytes)return
  if(!count||count>250000||bytes>32*MiB||bytes<count*46||offset>boundary-bytes)zipBad()
  const cd=offset>=start&&offset+bytes<=this.size
   ?new DataView(tail.buffer,tail.byteOffset+offset-start,bytes)
   :dv(await this.bytes(offset,bytes,signal))
  for(let i=0,pos=0;i<count;i++){
   if(pos+46>bytes||u32(cd,pos)!==0x02014b50)zipBad()
   const nameBytes=u16(cd,pos+28), extra=u16(cd,pos+30), comment=u16(cd,pos+32), next=pos+46+nameBytes+extra+comment
   if(next>bytes||u16(cd,pos+34))zipBad()
   const flags=u16(cd,pos+8), method=u16(cd,pos+10)
   const rawName=new Uint8Array(cd.buffer,cd.byteOffset+pos+46,nameBytes)
   const original=new TextDecoder('utf-8').decode(rawName)
   const p=original.includes('�')?'':path(original)
   let size=u32(cd,pos+24),packed=u32(cd,pos+20),local=u32(cd,pos+42)
   if(size===0xffffffff||packed===0xffffffff||local===0xffffffff){
    let x=pos+46+nameBytes, found=false
    const limit=x+extra
    while(x+4<=limit){
     const key=u16(cd,x), n=u16(cd,x+2), stop=x+4+n;x+=4
     if(stop>limit)zipBad()
     if(key===1){
      const large=()=>{if(x+8>stop)zipBad();const val=u64(cd,x);x+=8;return val}
      if(size===0xffffffff)size=large()
      if(packed===0xffffffff)packed=large()
      if(local===0xffffffff)local=large()
      found=true;break
     }
     x=stop
    }
    if(!found)zipBad()
   }
   if(p&&!original.endsWith('/')){
    if(this.entries.has(p)||local>=offset||packed>offset-local)zipBad()
    const member={name:leaf(p),path:p,type:'file',size,packed,offset:local,method,flags,crc:u32(cd,pos+16)}
    this.entries.set(p,member)
    const key=norm(p)
    if(!this.normalized.has(key))this.normalized.set(key,member)
   }
   pos=next
  }
 }
 lookup(p:string){return this.entries.get(p)||this.normalized.get(norm(p))}
 async response(p:string,signal:AbortSignal,max=Number.MAX_SAFE_INTEGER){
  const item=this.lookup(p)
  if(!item)throw Error(t('Не найден файл: ','Missing file: ')+p)
  if(item.size>max)fail(t('Слишком большой файл: ','File too large: ')+p)
  if((item.flags&1)||!(item.method===0||item.method===8))fail(t('Файл в ZIP зашифрован или сжат неподдерживаемым способом: ','Encrypted or unsupported ZIP member: ')+p)
  const local=dv(await this.bytes(item.offset,30,signal))
  if(u32(local,0)!==0x04034b50||u16(local,8)!==item.method||(u16(local,6)&1))zipBad()
  const start=item.offset+30+u16(local,26)+u16(local,28)
  let stream=item.packed?await this.span(start,item.packed,signal):new Blob().stream()
  if(item.method===8){const inflate=new DecompressionStream('deflate-raw');stream=stream.pipeThrough({readable:inflate.readable,writable:inflate.writable as WritableStream<Uint8Array>})}
  let length=0,crc=0xffffffff
  stream=stream.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({
   transform(chunk,ctl){
    signal.throwIfAborted()
    length+=chunk.byteLength;if(length>item.size)zipBad()
    for(const b of chunk)crc=(crc>>>8)^zipCrc[(crc^b)&255]
    ctl.enqueue(chunk)
   },
   flush(){if(length!==item.size||((crc^0xffffffff)>>>0)!==item.crc)zipBad()}
  }))
  return new Response(stream,{headers:{'Content-Length':String(item.size),'Content-Type':zipMime(item.name)}})
 }
}
class Source {
 private folderItems=new Map<string,Item>()
 ia:boolean; yd:boolean; key:string; start=''; remote?:RemoteZip; private mediaUrls=new Map<string,Promise<string>>();private mediaCache=new Map<string,{url:string,size:number}>();private mediaBytes=0; lists=new Map<string,Promise<Item[]>>()
 files=new Map<string,Item>(); links=new Map<string,{until:number,url:string}>()
 constructor(public url:string,public signal:AbortSignal,public zip='',private localFile?:File){
  if(localFile){this.ia=false;this.yd=false;this.key='';return}
  const u=new URL(url)
  if(u.protocol!=='https:'||u.username||u.password||u.port)fail(t('Нужна публичная HTTPS-ссылка','Use a public HTTPS link'))
  this.ia=isIA(url);this.yd=isYD(url)
  if(!this.ia&&!this.yd){this.key='';return}
  const m=this.ia?u.pathname.match(/^\/(?:details|download)\/([\w.-]+)(?:\/(.*))?$/):u.pathname.match(/^(\/[di]\/[^/]+)(?:\/(.*))?$/)
  if(!m||!(this.ia?/^(www\.)?archive\.org$/:/^(disk(\.360)?\.yandex\.(ru|com|by|kz|com\.tr)|yadi\.sk)$/).test(u.hostname))throw Error(t('Поддерживаются ссылки Яндекс Диска и Internet Archive','Use a Yandex Disk or Internet Archive link'))
  this.key=this.ia?m[1]:u.origin+m[1]
  this.start=decodeURIComponent(m[2]||'').replace(/\/+$/,'')
 }
 async json(url:string){return (await request(url,this.signal)).json()}
 async list(dir:string){
  const k=dir.replace(/\/$/,'')
  if(!this.lists.has(k))this.lists.set(k,this.loadFolder(k))
  return this.lists.get(k)!
 }
 async loadFolder(dir:string){
  const out:Item[]=[]
  for(;;){
   const q=new URLSearchParams({public_key:this.key,limit:'1000',offset:String(out.length),fields:'name,type,path,size,_embedded.total,_embedded.items.name,_embedded.items.type,_embedded.items.path,_embedded.items.size,_embedded.items.md5'})
   if(dir)q.set('path','/'+dir)
   const obj=await this.json(api+'?'+q)
   if(obj.type==='file')return [{name:obj.name,path:dir,type:'file',size:obj.size}]
   const page=obj._embedded
   if(!page?.items)fail(noXml())
   for(const v of page.items)out.push({...v,path:(dir?dir+'/':'')+v.name})
   if(!page.items.length||out.length>=page.total)break
  }
  for(const item of out)this.folderItems.set(item.path,item)
  return out
 }
 archiveBase(){return 'https://archive.org/download/'+this.key+'/'}
 async archive(){
  this.files.clear()
  if(this.zip){
   const html=await textFile(this.archiveBase()+enc(this.zip)+'/',this.signal)
   // View Archive rows contain relative member names. Never insert remote markup into the page.
   const rows=html.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)||[]
   for(const row of rows){
    const ref=row.match(/href="([^"]+)"/i)?.[1];if(!ref)continue
    const u=new URL(ref,'https://archive.org'),prefix='/download/'+this.key+'/'+this.zip+'/'
    const decoded=decodeURIComponent(u.pathname)
    if(!decoded.startsWith(prefix))continue
    const p=path(decoded.slice(prefix.length))
    if(p)this.files.set(p,{path:p,name:leaf(p),type:'file',size:Number(row.match(/id="size">([0-9]+)/)?.[1])||undefined})
   }
  }else{
   const meta=await this.json('https://archive.org/metadata/'+this.key)
   if(!meta.files||meta.metadata?.['access-restricted-item']==='true')fail(t('Нет открытых файлов','No public files'))
   for(const f of meta.files)if(f.source==='original'&&path(f.name))this.files.set(f.name,{name:leaf(f.name),type:'file',size:Number(f.size),path:f.name,md5:f.md5})
  }
 }
 private async mountZip(file?:Item){
  if(this.remote)return
  if(this.localFile){
   this.zip=this.localFile.name
   const zip=new RemoteZip(this.localFile.size,undefined,this.localFile)
   await zip.index(this.signal);this.remote=zip;this.files=zip.entries;return
  }
  const u=new URL(this.url)
  let endpoint:(signal:AbortSignal)=>Promise<string>, size:number
  if(this.yd){
   const q=new URLSearchParams({public_key:this.key})
   if(this.start)q.set('path','/'+this.start)
   const item=file||await this.json(api+'?'+q)
   if(item.type!=='file'||!/\.zip$/i.test(item.name))fail(t('Укажите публичную ссылку на один ZIP-файл','Use a public link to one ZIP file'))
   size=Number(item.size)
   let link:{url:string,expires:number}|undefined, pending:Promise<string>|undefined
   endpoint=async signal=>{
    if(link&&link.expires>Date.now())return link.url
    if(!pending)pending=(async()=>{
     const obj=await (await request(api+'/download?'+q,signal)).json()
     const dl=new URL(obj.href)
     if(dl.protocol!=='https:'||dl.username||dl.password)fail(t('Нет ссылки на ZIP','ZIP download link unavailable'))
     link={url:dl.href,expires:Date.now()+240000};return dl.href
    })().finally(()=>{pending=undefined})
    return pending
   }
   this.zip=item.name
  }else{
   size=await directSize(this.url,this.signal)
   endpoint=async()=>this.url
   this.zip=leaf(u.pathname)||'ZIP'
   try{this.zip=decodeURIComponent(this.zip)}catch{}
  }
  if(!Number.isSafeInteger(size)||size<=0)zipSize()
  const zip=new RemoteZip(size,endpoint)
  await zip.index(this.signal);this.remote=zip;this.files=zip.entries
 }
 async loadKnown(c:Candidate){
  if(this.ia)await this.archive()
  else if(c.remoteZip||!this.yd)await this.mountZip()
 }
 async read(p:string,signal=this.signal,max=64*MiB){
  if(!this.remote)return textFile(await this.link(p),signal,max)
  return (await this.remote.response(p,signal,max)).text()
 }
 async retrieve(p:string,signal:AbortSignal,max=Number.MAX_SAFE_INTEGER){
  return this.remote?this.remote.response(p,signal,max):request(await this.link(p),signal)
 }
 async discover():Promise<Candidate[]>{
  const result:Candidate[]=[]
  const record=(p:string)=>result.push({url:this.url,xml:p,zip:this.zip,...(this.localFile?{localFile:this.localFile}:this.remote?{remoteZip:true}:{})})
  if(!this.ia){
   if(!this.yd)await this.mountZip()
   else{
    const initial=await this.list(this.start)
    const file=initial.find(f=>f.type==='file'&&f.path===this.start&&/\.zip$/i.test(f.name))
    if(file)await this.mountZip(file)
   }
   if(this.remote){
    for(const p of this.files.keys())if(norm(leaf(p))==='gamelist.xml')record(p)
    if(!result.length)fail(noXml())
    return result
   }
  }
  if(this.ia){
   await this.archive()
   const all=[...this.files.keys()].filter(p=>!this.start||p===this.start||p.startsWith(this.start+'/')||this.start.startsWith(p+'/'))
   all.filter(p=>norm(leaf(p))==='gamelist.xml').forEach(record)
   if(!result.length){
    const zips=all.filter(p=>/\.zip$/i.test(p))
    if(zips.length>12)fail(t('Укажите ссылку на один ZIP-сборник','Provide the link to one ZIP collection'))
    for(const z of zips){this.zip=z;await this.archive();for(const p of this.files.keys())if(norm(leaf(p))==='gamelist.xml')record(p)}
   }
  }else{
   let dirs=[this.start]
   for(let depth=0;depth<=3&&dirs.length;depth++){
    const next:string[]=[]
    for(let i=0;i<dirs.length;i+=3)await Promise.all(dirs.slice(i,i+3).map(async dir=>{
     const items=await this.list(dir)
     const gl=items.find(a=>norm(a.name)==='gamelist.xml')
     if(gl)record(gl.path)
     else for(const f of items)if(f.type==='dir'&&!/^(media|manuals|images|videos|downloaded_images|downloaded_videos)$/i.test(f.name))next.push(f.path)
    }))
    dirs=next
    if(dirs.length>100&&!result.length)fail(noXml())
    if(dirs.length>100)break
   }
  }
  if(!result.length)fail(noXml())
  return result
 }
 async link(p:string){
  if(!path(p))fail(t('Недопустимый путь','Invalid path'))
  if(this.remote){
   const old=this.mediaUrls.get(p);if(old)return old
   const signal=this.signal
   const get=(async()=>{
    const r=await this.remote!.response(p,signal,32*MiB),blob=await r.blob()
    signal.throwIfAborted()
    const url=URL.createObjectURL(blob)
    const clear=()=>{URL.revokeObjectURL(url);signal.removeEventListener('abort',clear)}
    signal.addEventListener('abort',clear,{once:true})
    this.mediaCache.set(p,{url,size:blob.size});this.mediaBytes+=blob.size
    while(this.mediaBytes>64*MiB||this.mediaCache.size>100){
     const key=this.mediaCache.keys().next().value as string
     const entry=this.mediaCache.get(key)!
     this.mediaCache.delete(key);this.mediaUrls.delete(key);this.mediaBytes-=entry.size
     // Existing image decoders can finish; free bytes once the current frame has loaded.
     setTimeout(()=>URL.revokeObjectURL(entry.url),5000)
    }
    return url
   })().catch(e=>{this.mediaUrls.delete(p);throw e})
   this.mediaUrls.set(p,get)
   return get
  }
  if(this.ia)return this.archiveBase()+(this.zip?enc(this.zip)+'/':'')+enc(p)
  const old=this.links.get(p);if(old&&old.until>Date.now())return old.url
  const obj=await this.json(api+'/download?'+new URLSearchParams({public_key:this.key,path:'/'+p}))
  if(!obj.href?.startsWith('https://'))fail(t('Нет ссылки на файл','File link unavailable'))
  this.links.set(p,{url:obj.href,until:Date.now()+240000});return String(obj.href)
 }
 async lookup(p:string){
  if(this.remote)return this.remote.lookup(p)
  if(this.ia)return this.files.get(p)||[...this.files.values()].find(i=>norm(i.path)===norm(p))
  const files=await this.list(folder(p))
  return this.folderItems.get(p)||files.find(i=>norm(i.path)===norm(p))
 }
}
const media='image thumbnail marquee wheel boxart boxback cartridge titleshot screenshot fanart mix map bezel video manual magazine box logo maps tips'.split(' ')
const field=(g:Element,tag:string)=>g.querySelector(tag)?.textContent?.trim()||''
const mediaPath=(g:Element,k:string)=>k==='maps'?path(g.querySelector('maps > map')?.getAttribute('path')||field(g,k)):path(field(g,k))
function parse(raw:string){
 if(/<!DOCTYPE/i.test(raw))fail(t('XML с DTD не поддерживается','DTD is unsupported'))
 const parseXML=(s:string)=>new DOMParser().parseFromString(s,'application/xml')
 let xml=parseXML(raw)
 if(xml.querySelector('parsererror'))xml=parseXML(raw.replace(/&(?!#\d+;|#x[\da-f]+;|\w+;)/gi,'&amp;').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,''))
 if(xml.querySelector('parsererror')||norm(xml.documentElement.tagName)!=='gamelist')fail(t('Ошибка чтения gamelist.xml','Invalid gamelist.xml'))
 const hidden=new Set<string>(),seen=new Set<string>(),games:Game[]=[]
 const nodes=[...xml.documentElement.children].filter(g=>g.tagName==='game')
 for(const n of nodes)if(/^(1|true)$/i.test(field(n,'hidden')))hidden.add(path(field(n,'path')))
 for(const node of nodes){
  const p=path(field(node,'path'))
  if(!p||seen.has(p)||hidden.has(p))continue
  seen.add(p)
  games.push({node,path:p,name:field(node,'name')||leaf(p).replace(/\.[^.]+$/,''),year:field(node,'releasedate').slice(0,4),genre:field(node,'genre'),players:field(node,'players'),cover:['thumbnail','boxart','box','image','screenshot','mix','titleshot','marquee'].map(k=>mediaPath(node,k)).find(Boolean)||'',mark:''})
 }
 return {xml,games}
}
const titleMap:Record<string,string>={psx:'PlayStation',gb:'Game Boy',gbc:'Game Boy Color',nes:'NES',snes:'SNES',megadrive:'Mega Drive',n64:'Nintendo 64',psp:'PSP',sega32x:'Sega 32X',mastersystem:'Master System',gamegear:'Game Gear',segacd:'Sega CD',pcengine:'PC Engine',saturn:'Sega Saturn'}
const titleOf=(c:Candidate)=>folder(c.xml).split('/').at(-2)||c.zip.replace(/\.zip$/i,'')||'Catalog' 
const id=(c:Candidate)=>JSON.stringify([c.url,c.xml,c.zip,...(c.localFile?[c.localFile.size,c.localFile.lastModified]:[])])
const findSaved=(c:Candidate)=>c.localFile?undefined:saved.find(s=>id(s)===id(c))
function count(n:number){return n+' '+t(n%100>=11&&n%100<=14?'игр':n%10===1?'игра':[2,3,4].includes(n%10)?'игры':'игр',n===1?'game':'games')}
type Catalog=ReturnType<typeof parse>&{s:Source,c:Candidate,title:string,base:string}
let cur:Catalog|null=null,selected=new Set<string>(),shown:Game[]=[],limit=45,search='',genre='',sort='name',onlyNew=false
let choices:Candidate[]=[],editing=-1,detail:Game|undefined
const THEME_ICON_SUN="<svg class=\"theme-sun\" width=\"1em\" height=\"1em\" aria-hidden=\"true\" style=\"display:block\" xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"30.4 24.1 464.0 464.0\" transform=\"rotate(180)\"><g class=\"sun-rays\" stroke=\"#ffb300\" stroke-width=\"16\" stroke-linecap=\"round\"><line pathLength=\"1\" x1=\"262.4\" y1=\"80.1\" x2=\"262.4\" y2=\"34.1\"/><line pathLength=\"1\" x1=\"329.7\" y1=\"93.5\" x2=\"338.9\" y2=\"71.3\"/><line pathLength=\"1\" x1=\"386.8\" y1=\"131.6\" x2=\"419.3\" y2=\"99.1\"/><line pathLength=\"1\" x1=\"425.0\" y1=\"188.7\" x2=\"447.1\" y2=\"179.6\"/><line pathLength=\"1\" x1=\"438.4\" y1=\"256.1\" x2=\"484.4\" y2=\"256.1\"/><line pathLength=\"1\" x1=\"425.0\" y1=\"323.4\" x2=\"447.1\" y2=\"332.6\"/><line pathLength=\"1\" x1=\"386.8\" y1=\"380.5\" x2=\"419.3\" y2=\"413.1\"/><line pathLength=\"1\" x1=\"329.7\" y1=\"418.7\" x2=\"338.9\" y2=\"440.9\"/><line pathLength=\"1\" x1=\"262.4\" y1=\"432.1\" x2=\"262.4\" y2=\"478.1\"/><line pathLength=\"1\" x1=\"195.0\" y1=\"418.7\" x2=\"185.8\" y2=\"440.9\"/><line pathLength=\"1\" x1=\"137.9\" y1=\"380.5\" x2=\"105.4\" y2=\"413.1\"/><line pathLength=\"1\" x1=\"99.7\" y1=\"323.4\" x2=\"77.6\" y2=\"332.6\"/><line pathLength=\"1\" x1=\"86.4\" y1=\"256.1\" x2=\"40.4\" y2=\"256.1\"/><line pathLength=\"1\" x1=\"99.7\" y1=\"188.7\" x2=\"77.6\" y2=\"179.6\"/><line pathLength=\"1\" x1=\"137.9\" y1=\"131.6\" x2=\"105.4\" y2=\"99.1\"/><line pathLength=\"1\" x1=\"195.0\" y1=\"93.5\" x2=\"185.8\" y2=\"71.3\"/></g><g><g><circle style=\"fill:#f7c931;\" cx=\"262.352\" cy=\"256.091\" r=\"148.94\"/></g><g><path style=\"fill:#ffb300;\" d=\"M166.905,256.091c0-73.127,52.701-133.942,122.194-146.544c-8.678-1.574-17.617-2.4-26.748-2.4 c-82.26,0-148.944,66.684-148.944,148.944s66.684,148.944,148.944,148.944c9.131,0,18.071-0.826,26.748-2.4 C219.607,390.033,166.905,329.218,166.905,256.091z\"/><path style=\"fill:#ffb300;\" d=\"M367.456,300.387c-0.807,0-1.629-0.125-2.438-0.39c-4.115-1.345-6.36-5.772-5.016-9.887 c3.58-10.952,5.395-22.398,5.395-34.019c0-4.329,3.51-7.84,7.84-7.84s7.84,3.51,7.84,7.84c0,13.279-2.076,26.364-6.17,38.89 C373.825,298.287,370.755,300.387,367.456,300.387z\"/><path style=\"fill:#ffb300;\" d=\"M281.708,378.606c-3.579,0-6.811-2.467-7.638-6.104c-0.96-4.223,1.686-8.423,5.908-9.381 c24.888-5.654,47.207-20.014,62.847-40.436c2.634-3.437,7.555-4.09,10.991-1.458c3.438,2.633,4.09,7.553,1.458,10.991 c-17.863,23.324-43.369,39.729-71.822,46.193C282.869,378.542,282.284,378.606,281.708,378.606z\"/></g></g></svg>"
const THEME_ICON_MOON="<svg width=\"1em\" height=\"1em\" aria-hidden=\"true\" style=\"display:block\" xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 512 512\"><g transform=\"rotate(-90 256 256)\"><g><g><path style=\"fill:#FCE4A8;\" d=\"M90.822,60.408c105.574-92.296,264.984-76,357.28,29.574s84.138,262.286-21.436,354.583 S158.688,529.26,66.392,423.687S-14.752,152.704,90.822,60.408z\"/><path style=\"fill:#F6D89C;\" d=\"M107.702,89.331c99.918-87.352,248.823-74.176,333.823,23.051s75.389,243.385-24.528,330.736 c-99.918,87.352-251.733,82.319-336.733-14.909S7.784,176.683,107.702,89.331z\"/><g><path style=\"fill:#F0C684;\" d=\"M244.034,141.578C226.114,178.849,181.001,192.92,143.73,175 c-37.271-17.92-53.236-61.358-35.316-98.629c17.92-37.271,62.836-54.047,100.107-36.127 C245.792,58.164,261.954,104.307,244.034,141.578z\"/><path style=\"opacity:0.06;fill:#040000;\" d=\"M128.089,97.737c17.92-37.271,62.836-54.047,100.107-36.127 c4.127,1.984,7.995,4.316,11.586,6.943c-7.335-11.909-17.951-21.909-31.261-28.309c-37.271-17.92-82.187-1.144-100.107,36.127 c-15.805,32.873-5.247,70.539,23.036,91.267C118.965,147.179,116.792,121.234,128.089,97.737z\"/></g><path style=\"fill:#F0C684;\" d=\"M217.126,218.456c-1.17-5.733,2.71-11.178,8.442-12.348c5.733-1.17,11.248,2.359,12.418,8.092 s-2.456,11.466-8.189,12.636C224.065,228.005,218.296,224.189,217.126,218.456z\"/><path style=\"opacity:0.5;fill:#FFFFFF;\" d=\"M363.159,97.031c-1.17-5.733,2.71-11.178,8.442-12.348s11.248,2.359,12.418,8.092 c1.17,5.733-2.456,11.466-8.189,12.636C370.097,106.581,364.328,102.764,363.159,97.031z\"/><path style=\"fill:#F0C684;\" d=\"M282.758,398.482c8.691-7.598,21.813-6.256,29.411,2.434c7.598,8.691,6.926,21.591-1.765,29.189 c-8.691,7.598-22.06,6.972-29.658-1.719C273.149,419.697,274.067,406.08,282.758,398.482z\"/><path style=\"opacity:0.5;fill:#FFFFFF;\" d=\"M58.328,221.051c-1.17-5.733,2.71-11.178,8.442-12.348 c5.733-1.17,11.248,2.359,12.418,8.092c1.17,5.733-2.456,11.466-8.189,12.636C65.267,230.6,59.498,226.784,58.328,221.051z\"/><path style=\"fill:#F0C684;\" d=\"M468.957,281.792c-3.725,36.65-37.257,62.1-73.907,58.374c-36.65-3.725-63.179-35.28-59.453-71.93 c3.725-36.65,36.273-64.306,72.923-60.581C445.17,211.381,472.683,245.142,468.957,281.792z\"/><g><path style=\"fill:#F0C684;\" d=\"M173.243,331.228c14.631,25.328,4.867,57.296-20.461,71.927 c-25.328,14.631-57.072,6.642-71.703-18.687c-14.631-25.328-6.526-58.259,18.802-72.89 C125.209,296.946,158.611,305.899,173.243,331.228z\"/><path style=\"opacity:0.06;fill:#040000;\" d=\"M112.82,324.421c18.464-10.666,41.211-8.787,57.856,2.82 c-15.693-22.239-46.848-29.497-70.796-15.664c-25.328,14.631-33.433,47.562-18.802,72.89c4.04,6.993,9.388,12.657,15.541,16.895 c-0.915-1.299-1.789-2.644-2.602-4.052C79.387,371.983,87.492,339.052,112.82,324.421z\"/></g><path style=\"opacity:0.06;fill:#040000;\" d=\"M349.708,282.184c3.725-36.65,36.272-64.306,72.923-60.581 c12.217,1.242,23.416,5.824,32.783,12.736c-11.007-14.534-27.695-24.731-46.895-26.682c-36.65-3.725-69.197,23.931-72.922,60.581 c-2.465,24.248,8.316,46.262,26.507,59.465C352.784,315.151,347.977,299.219,349.708,282.184z\"/></g><path style=\"opacity:0.1;fill:#040000;\" d=\"M254.816,381.8c-105.36,0-198.423-52.065-254.726-131.657 C-2.613,349.865,55.643,444.482,154.03,486.89c128.776,55.508,279.654,1.534,335.162-127.242 c15.267-35.419,21.657-72.749,20.289-109.419C453.171,329.772,360.138,381.8,254.816,381.8z\"/></g></g></svg>"
function chrome(animateSun=false){
 root.lang=ru?'ru':'en';root.dataset.theme=dark?'dark':'light'
 const homeLink=el('#home-link')
 homeLink.setAttribute('aria-label',t('Save Sync: главная страница','Save Sync: home page'))
 if(cur)homeLink.removeAttribute('aria-current');else homeLink.setAttribute('aria-current','page')
 el('#subtitle').textContent=t('Каталог игр','Game catalog');document.title='Save Sync · '+el('#subtitle').textContent
 el('#options').innerHTML=`<button data-a="lang">${icon('globe')}${t('RU','EN')}</button>`
 const theme=el<HTMLButtonElement>('#theme-toggle')
 const themeLabel=dark?t('Включить светлую тему','Switch to light theme'):t('Включить тёмную тему','Switch to dark theme')
 theme.setAttribute('aria-label',themeLabel);theme.title=themeLabel
 theme.innerHTML=dark?THEME_ICON_MOON:THEME_ICON_SUN
 if(animateSun&&!dark){
  const sun=theme.querySelector('svg')
  if(sun){
   sun.querySelectorAll<SVGLineElement>('.sun-rays line').forEach((line,i)=>{line.style.animationDelay=(((i+8)%16)*.03)+'s'})
   sun.classList.add('sun-rays-anim')
  }
 }
 el('footer').innerHTML=`<span>${t("Save Sync для Batocera, KNULLI и Recalbox: облачная синхронизация сохранений, копирование и загрузка ромов.", "Save Sync for Batocera, KNULLI and Recalbox: cloud save synchronization, ROM copying and downloads.")}</span><a href="https://github.com/1DeX6/save-sync" target="_blank" rel="noopener noreferrer">${icon('github')} GitHub ${icon('external-link')}</a>`
}
function home(){
 fresh();cur=null;selected.clear();cancel();app.className='container home';document.body.classList.remove('inCatalog');chrome()
 app.innerHTML=`<section class="hero"><h2>${t('Открыть сборник','Open a collection')}</h2>
 <p>${t('Вставьте публичную ссылку на Яндекс Диск, Internet Archive или ZIP','Paste a public Yandex Disk, Internet Archive or ZIP link')}</p>
 <form id="open"><label class="input">${icon('link-2')}<input autocomplete="off" type="url" required id="url" aria-label="URL" placeholder="${t('Публичная ссылка','Public link')}">${btn('paste','clipboard',t('Вставить','Paste'))}</label>
 <button class="primary">${t('Открыть','Open')} ${icon('arrow-right')}</button></form>
 <div class="local-zip">
 <button type="button" class="local-picker" data-a="local-zip">${icon('folder-open')}${t('Открыть ZIP с устройства','Open ZIP from device')}</button>
 <input id="local-zip" type="file" accept=".zip,application/zip,application/x-zip-compressed" hidden>
 </div></section>
 <div class="section"><h3>${icon('star')} ${t('Мои сборники','My collections')}</h3>${saved.length?btn('watch','refresh-cw',t('Проверить все сборники','Check all collections')):''}</div>
 <div class="saved">${saved.map((s,i)=>`<article><button data-a="saved:${i}" class="savedMain"><span class="system c${i%4}">${icon('gamepad-2')}</span><span><b>${h(s.title)}</b><small>${source(s.url)} · ${count(s.count)}</small>${s.changes?`<em>${t('Изменений','Changes')}: ${s.changes}</em>`:''}</span></button>${btn('edit:'+i,'settings-2',t('Редактировать','Edit bookmark'))}</article>`).join('')}</div>
 ${saved.length?'':`<div class="empty"><span class="library">${icon('library-big')}</span><div><b>${t('Здесь будут ваши сборники','Your collections will appear here')}</b><p>${t('Откройте ссылку и нажмите на закладку в каталоге.','Open a link and use the bookmark in the catalog.')}</p></div></div>`}
 <details><summary>${t('Какие ссылки подойдут?','Which links work?')}</summary><p>${t('Подойдут открытая папка Яндекс Диска, сборник Internet Archive или ссылка на ZIP. В сборнике нужен gamelist.xml. ZIP на Яндекс Диске и по прямой HTTPS-ссылке читается по частям, если это разрешает хостинг. Если списков несколько, можно выбрать нужный. Закладки хранятся в этом браузере.','Open a public Yandex Disk folder, an Internet Archive item, or a ZIP link. The collection needs gamelist.xml. Yandex Disk and direct HTTPS ZIP links are read in parts if the host allows it. Choose a list if there are several. Bookmarks stay in this browser.')}</p></details>`
 el<HTMLFormElement>('#open').onsubmit=e=>{e.preventDefault();openURL(el<HTMLInputElement>('#url').value.trim())}
 const chooser=el<HTMLInputElement>('#local-zip')
 chooser.onchange=()=>{
  const file=chooser.files?.[0];chooser.value=''
  if(file)void openURL('',undefined,file)
 }
 const drop=el<HTMLElement>('.hero')
 const isFileDrag=(e:DragEvent)=>Array.from(e.dataTransfer?.types||[]).includes('Files')
 drop.ondragover=e=>{
  if(!isFileDrag(e))return
  e.preventDefault()
  if(e.dataTransfer)e.dataTransfer.dropEffect='copy'
  drop.classList.add('file-drag')
 }
 drop.ondragleave=e=>{
  if(!(e.relatedTarget instanceof Node)||!drop.contains(e.relatedTarget))drop.classList.remove('file-drag')
 }
 drop.ondrop=e=>{
  drop.classList.remove('file-drag')
  if(!isFileDrag(e))return
  e.preventDefault()
  const files=e.dataTransfer?.files
  if(files?.length===1)void openURL('',undefined,files[0])
  else if(files?.length)errorPopup(Error(t('Выберите один ZIP-архив','Choose one ZIP archive')))
 }
 scrollTo(0,0)
}
function popup(title:string,html:string,game=false){
 activeImageGallery?.close();resetMediaPreview()
 modal.classList.toggle('game-dialog',game)
 startedOnBackdrop=false
 modal.innerHTML=`<div class="section modal-head"><h3 id="modal-title">${h(title)}</h3>${btn('close','x',t('Закрыть','Close'))}</div>${html}`
 modal.scrollTop=0
 if(!modal.open)modal.showModal()
}
let task:AbortController|undefined
function busy(msg:string,files=false){
 task?.abort();task=new AbortController()
 popup(msg,`<div class="progress">${icon('loader-circle')}${files?`<div class="file-progress"><strong id="file-progress-count" role="status">${t('Ищем файлы и зависимости…','Looking up files and dependencies…')}</strong><span id="status"></span><small id="file-progress-size"></small></div>`:`<span id="status">${t('Получаем список файлов…','Getting file list…')}</span>`}</div><button data-a="close">${t('Отмена','Cancel')}</button>`)
 return task.signal
}
function cancel(){task?.abort();task=undefined;choices=[];individualFiles=[];modal.close()}
modal.oncancel=cancel
let startedOnBackdrop=false
function outsideGameDialog(e:MouseEvent){
 if(!modal.open||!modal.classList.contains('game-dialog')||e.target!==modal)return false
 const {left,top,right,bottom}=modal.getBoundingClientRect()
 return e.clientX<left||e.clientX>=right||e.clientY<top||e.clientY>=bottom
}
modal.addEventListener('pointerdown',e=>{startedOnBackdrop=e.isPrimary&&e.button===0&&outsideGameDialog(e)})
modal.addEventListener('pointercancel',()=>{startedOnBackdrop=false})
modal.addEventListener('click',e=>{
 const startedOutside=startedOnBackdrop
 startedOnBackdrop=false
 if(e.detail>0&&startedOutside&&outsideGameDialog(e))cancel()
})
function errorPopup(e:unknown){popup(t('Не удалось выполнить операцию','Operation failed'),`<p>${h(errorText(e))}</p><button data-a="close">OK</button>`)}
async function openURL(url:string,known?:Candidate,localFile=known?.localFile){
 choices=[]
 const sig=busy(localFile?t('Читаем ZIP с устройства','Reading ZIP from device'):t('Открываем сборник','Opening collection'))
 try{
  if(localFile){
   if(!/\.zip$/i.test(localFile.name))fail(t('Выберите ZIP-архив','Choose a ZIP archive'))
  }else if(!/^https:\/\//i.test(url))fail(t('Вставьте публичную HTTPS-ссылку','Paste a public HTTPS link'))
  const s=new Source(url,sig,known?.zip,localFile)
  if(known)await s.loadKnown(known)
  const candidates=known?[known]:await s.discover()
  sig.throwIfAborted()
  if(candidates.length>1){
   choices=candidates
   popup(t('Выберите каталог','Choose catalog'),choices.map((c,i)=>`<button class="choice" data-a="choose:${i}">${icon('folder-open')}${h((c.zip?c.zip+'/':'')+c.xml)}</button>`).join(''));return
  }
  await enter(s,candidates[0],sig)
 }catch(e){if(!sig.aborted)errorPopup(e)}
}
// Compare XML records locally without polling or storing URLs issued by providers.
function signatures(games:Game[]){
 return games.map(g=>{
  let hash=0
  for(const c of g.node.textContent||'')hash=(Math.imul(hash,31)+c.charCodeAt(0))|0
  return [g.path,hash] as const
 })
}
function snapshot(s:Saved,games:Game[],ack=false){
 const key='seen.'+id(s),prev=read<[string,number][]>(key,[])
 const current=signatures(games),old=new Map(prev)
 let changes=0
 if(!ack&&prev.length){
  current.forEach(([p,hash],i)=>{
   const state=!old.has(p)?'new':old.get(p)!==hash?'changed':''
   games[i].mark=state
   if(state)changes++
   old.delete(p)
  })
 }else{
  write(key,current)
  for(const g of games)g.mark=''
 }
 s.removed=ack?0:old.size
 s.changes=changes+s.removed;s.count=games.length;s.stamp=Date.now();write('saved',saved)
}
async function scan(s:Source,c:Candidate){
 const raw=await s.read(c.xml)
 const data=parse(raw),base=folder(c.xml)
 if(s.ia||s.remote){
  const paths=new Map([...s.files.values()].map(item=>[norm(item.path),item]))
  data.games=data.games.filter(g=>{
   const item=s.files.get(base+g.path)||paths.get(norm(base+g.path))
   g.size=item?.size
   return !!item
  })
 }
 if(!data.games.length)fail(t('Нет видимых игр в gamelist.xml','No visible games in gamelist.xml'))
 return {...data,base,s,c}
}
async function enter(s:Source,c:Candidate,sig:AbortSignal){
 el('#status').textContent=t('Читаем gamelist.xml…','Reading gamelist.xml…')
 const data=await scan(s,c);sig.throwIfAborted()
 const old=findSaved(c),name=field(data.xml.documentElement, "provider > system")||titleOf(c)
 if(old)snapshot(old,data.games)
 const refresh=cur&&id(cur.c)===id(c)
 if(!refresh){search='';genre='';sort='name';onlyNew=false;selected.clear();history.pushState({catalog:true},'')}
 else selected=new Set(data.games.filter(g=>selected.has(g.path)).map(g=>g.path))
 s.signal=fresh();cur={...data,title:old?.title||titleMap[norm(name)]||name}
 task=undefined;modal.close();catalog();scrollTo(0,0)
}
async function watch(){
 const sig=busy(t('Проверяем сборники','Checking collections'));let errors:string[]=[]
 for(const c of saved){
  if(sig.aborted)return
  el('#status').textContent=c.title
  try{const s=new Source(c.url,sig,c.zip);await s.loadKnown(c)
   const data=await scan(s,c);sig.throwIfAborted();snapshot(c,data.games)
  }catch{errors.push(c.title)}
 }
 if(!sig.aborted){cancel();home();say(errors.length?t('Не проверены: ','Check failed: ')+errors.join(', '):t('Изменений: ','Changes: ')+saved.reduce((n,s)=>n+s.changes,0))}
}
function catalog(){
 if(!cur)return
 chrome();app.className='container catalog';document.body.classList.add('inCatalog')
 const {c,title,games}=cur,book=findSaved(c),local=!!c.localFile
 const genres=[...new Set(games.flatMap(g=>g.genre.split(',').map(v=>v.trim()).filter(Boolean)))].sort()
 const news=games.filter(g=>g.mark).length,removed=book?.removed||0
 if(!news)onlyNew=false
 if(genre&&!genres.includes(genre))genre=''
 app.innerHTML=`<button class="back" data-a="back">${icon('arrow-left')}${t('Мои сборники','My collections')}</button>
 <div class="heading"><h2>${h(title)}</h2><span>${count(games.length)}</span><small class="provider">${icon(local?'folder-open':'cloud')}${local?t('ZIP с устройства','Local ZIP'):source(c.url)}</small>
 <div class="tools">${btn('refresh','refresh-cw',t('Обновить','Refresh'))}${local?'':btn('save','bookmark',book?t('Редактировать','Edit bookmark'):t('Сохранить сборник','Save collection'),book?'active savedFlag':'')}</div></div>
 ${news||removed?`<div class="actions">${removed?`<span>${t('Удалено','Removed')}: ${removed}</span>`:''}<button ${!news?'disabled':''} data-a="new" class="${onlyNew?'active':''}">${t('Новые и изменённые','New and changed')} · ${news}</button><button data-a="seen">${t('Сбросить отметки','Mark seen')}</button></div>`:''}
 <div class="filters"><label class="input">${icon('search')}<input id="q" type="search" value="${h(search)}" placeholder="${t('Поиск по играм','Search games')}"></label>
 <select id="genre" aria-label="${t('Жанр','Genre')}"><option value="">${t('Все жанры','All genres')}</option>${genres.map(g=>`<option ${g===genre?'selected':''}>${h(g)}</option>`).join('')}</select>
 <select id="sort" aria-label="${t('Сортировка','Sort')}"><option value="name">${t('По названию','Name')}</option><option value="year">${t('По году','Year')}</option><option value="orig">${t('Как в сборнике','Original order')}</option></select>
 <div class="views">${btn('list','list',t('Список','List'),!grid?'active':'')}${btn('grid','layout-grid',t('Плитка','Grid'),grid?'active':'')}</div></div>
 <div id="games"></div><div id="bar"></div>`
 el<HTMLInputElement>('#q').oninput=e=>{search=(e.target as HTMLInputElement).value;render()}
 el<HTMLSelectElement>('#genre').onchange=e=>{genre=(e.target as HTMLSelectElement).value;render()}
 el<HTMLSelectElement>('#sort').value=sort
 el<HTMLSelectElement>('#sort').onchange=e=>{sort=(e.target as HTMLSelectElement).value;render()}
 render()
}
let covers:HTMLImageElement[]=[],active=0
const observer=new IntersectionObserver(entries=>{
 for(const e of entries)if(e.isIntersecting){observer.unobserve(e.target);covers.push(e.target as HTMLImageElement)}
 pump()
},{rootMargin:'140px'})
function pump(){
 while(active<4&&covers.length){
  const img=covers.shift()!,cat=cur
  if(!img.isConnected||!cat)continue
  active++
  ;(async()=>{try{
   img.src=await cat.s.link(cat.base+img.dataset.path!);await img.decode();img.classList.add('loaded')
  }catch{img.hidden=true}finally{active--;pump()}})()
 }
}
function render(){
 if(!cur)return
 observer.disconnect();sizeObserver.disconnect();sizeQueue.length=0;covers=[];limit=0
 const q=norm(search.trim())
 shown=cur.games.filter(g=>(!onlyNew||g.mark)&&(!q||norm(g.name+' '+g.path).includes(q))&&(!genre||g.genre.split(',').map(v=>v.trim()).includes(genre)))
 if(sort==='name')shown.sort((a,b)=>a.name.localeCompare(b.name,ru?'ru':'en',{numeric:true}))
 if(sort==='year')shown.sort((a,b)=>b.year.localeCompare(a.year))
 const host=el('#games');host.className=grid?'grid':'rows';host.innerHTML=shown.length?'':`<p>${t('Игр не найдено','No games found')}</p>`
 more();bar()
}
const manualIcon='<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 7C9 4 5 4 2 5v15c4-1 7 0 10 2 3-2 6-3 10-2V5c-3-1-7-1-10 2z"/><path d="M12 7v15"/></svg>'
function getManualPath(g:Game){
 const p=mediaPath(g.node,'manual')
 return /[.](pdf|txt)$/i.test(p)?p:''
}
function romSize(bytes:number|undefined){
 if(!bytes||!Number.isFinite(bytes)||bytes<0)return ''
 const units=ru?['Б','КБ','МБ','ГБ','ТБ']:['B','KB','MB','GB','TB']
 let i=0
 while(bytes>=1024&&i<units.length-1){bytes/=1024;i++}
 return bytes.toFixed(i?1:0)+' '+units[i]
}
function romMeta(g:Game){
 const info=[/^\d{4}$/.test(g.year)&&g.year!=='0000'?g.year:'',romSize(g.size)]
 if(!grid)info.push(g.genre,g.players?t('Игроки: ','Players: ')+g.players:'')
 return info.filter(Boolean).join(' · ')
}
// Yandex lists are cached per directory. Only resolve metadata near the viewport.
const sizeQueue:HTMLElement[]=[]
let sizing=0
const sizeObserver=new IntersectionObserver(entries=>{
 for(const e of entries)if(e.isIntersecting){
  sizeObserver.unobserve(e.target)
  sizeQueue.push(e.target as HTMLElement)
 }
 fillSizes()
},{rootMargin:'160px'})
function fillSizes(){
 while(sizeQueue.length&&sizing<2){
  const label=sizeQueue.shift()!,cat=cur
  if(!cat||!label.isConnected)continue
  const g=shown[Number(label.dataset.rom)]
  if(!g)continue
  sizing++
  cat.s.lookup(cat.base+g.path).then(item=>{
   if(item?.type==='file'){
    g.size=item.size
    if(label.isConnected&&cur===cat)label.textContent=romMeta(g)
   }
  }).catch(()=>{/* A missing size must not interrupt browsing. */}).finally(()=>{sizing--;fillSizes()})
 }
}
function more(){
 el('#games').querySelector('.more')?.remove()
 const start=limit;limit=Math.min(shown.length,limit+45)
 const frag=document.createDocumentFragment()
 for(let i=start;i<limit;i++){
  const g=shown[i],row=document.createElement('article'),manual=getManualPath(g)
  const desc=grid?'':field(g.node,'desc')
  row.className='game'+(manual?' has-manual':'');row.innerHTML=`<button class="card" data-a="game:${i}"><span class="art">${icon('gamepad-2')}${g.cover?`<img alt="" data-path="${h(g.cover)}">`:''}</span><span class="caption"><b title="${h(g.name)}">${h(g.name)}</b><small data-rom="${i}">${h(romMeta(g))}</small>${desc?`<span class="rom-desc">${h(desc)}</span>`:''}</span></button>${manual?`<button type="button" class="manual-icon" data-a="game-manual:${i}" title="${t('Руководство к игре','Game manual')}" aria-label="${h(t('Руководство к игре','Game manual')+': '+g.name)}">${manualIcon}</button>`:''}<input type="checkbox" data-index="${i}" aria-label="${h(g.name)}" ${selected.has(g.path)?'checked':''}>${g.mark?`<em>${g.mark==='new'?t('Новая','New'):t('Изменена','Changed')}</em>`:''}`
  const img=row.querySelector('img');if(img)observer.observe(img)
  if(cur&&!cur.s.ia&&!cur.s.remote&&g.size===undefined)sizeObserver.observe(row.querySelector('[data-rom]')!)
  frag.append(row)
 }
 el('#games').append(frag)
 if(limit<shown.length)el('#games').insertAdjacentHTML('beforeend',`<button class="more" data-a="more">${t('Показать ещё','Show more')} · ${limit} / ${shown.length}</button>`)
}
function bar(){
 const n=selected.size
 el('#bar').innerHTML=n?`<b>${t('Выбрано','Selected')}: ${n}</b><button data-a="clear">${t('Снять выбор','Clear')}</button><button class="primary" data-a="download">${icon('download')}${t('Скачать','Download')}</button>`:''
 document.querySelectorAll<HTMLInputElement>('[data-index]').forEach(x=>x.checked=selected.has(shown[Number(x.dataset.index)].path))
}
function edit(i:number){
 editing=i;const s=saved[i]
 popup(t('Закладка','Bookmark'),`<label>${t('Название','Title')}<input class="full" id="rename" maxlength="80" value="${h(s.title)}"></label><dl class="bookmark-source"><div><dt>${icon('link-2')}${t('Ссылка','Link')}</dt><dd>${h(s.url)}</dd></div><div><dt>${icon('file-text')}${t('Список игр','Game list')}</dt><dd>${h(s.xml)}</dd></div></dl><small>${t('Проверено','Checked')} · ${new Date(s.stamp).toLocaleString()}</small>
 <div class="actions"><button data-a="delete">${icon('trash-2')}${t('Удалить','Delete')}</button><button class="primary" data-a="rename">${t('Сохранить','Save')}</button></div>`)
}
function displayRegion(value:string){
 switch(value.trim().toLowerCase()){
  case 'us':case 'usa':return t('США','USA')
  case 'jp':case 'jpn':case 'japan':return t('Япония','Japan')
  case 'eu':case 'eur':case 'europe':return t('Европа','Europe')
  case 'asi':case 'asia':return t('Азия','Asia')
  case 'wor':case 'world':return t('Весь мир','Worldwide')
  default:return value.trim()
 }
}
const gameMediaKinds=['image','boxart','screenshot','video','manual','marquee','fanart','thumbnail','cartridge','boxback','titleshot','map','wheel','mix','bezel','magazine','box','logo','maps']
function galleryImages(g:Game){
 const seen=new Set<string>()
 return gameMediaKinds.filter(k=>{
  const p=mediaPath(g.node,k)
  if(['video','manual','magazine'].includes(k)||!/[.](png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(p)||seen.has(p))return false
  seen.add(p);return true
 })
}
function galleryIndex(current:number,delta:number,length:number){return (current+delta+length)%length}
function showGame(g:Game,openManual=false){
 detail=g
 const get=(k:string)=>field(g.node,k)
 const meta=[
  [t('Год','Year'),g.year],
  [t('Жанр','Genre'),g.genre],
  [t('Разработчик','Developer'),get('developer')],
  [t('Издатель','Publisher'),get('publisher')],
  [t('Игроков','Players'),g.players.replace(/^(\d+)\s*-\s*(\d+)$/,'$1–$2')],
  [t('Регион','Region'),displayRegion(get('region'))]
 ].filter(([,value])=>value.trim())
 const tags=gameMediaKinds.filter(k=>k!=='manual'&&mediaPath(g.node,k)),manual=getManualPath(g)
 popup(g.name,`<div class="game-body">${tags.length?`<div class="game-media"><div id="preview"></div><div class="tags">${tags.map(k=>`<button data-a="media:${k}">${icon(k==='video'?'play':'image')}${h(label(k))}</button>`).join('')}</div></div>`:''}<div class="game-info">
 ${manual?`<section class="manual-panel" aria-labelledby="manual-title">
  <div class="manual-row"><strong id="manual-title">${manualIcon}${t('Руководство к игре','Game manual')}<small>${manual.slice(-3).toUpperCase()}</small></strong>
  <div class="manual-actions"><button type="button" aria-label="${t('Открыть руководство','Open manual')}">${icon('external-link')}${t('Открыть','Open')}</button><button type="button" aria-label="${t('Скачать руководство','Download manual')}">${icon('download')}${t('Скачать','Download')}</button></div></div>
  <div class="manual-status" role="status"></div></section>`:''}
 ${meta.length?`<dl class="game-meta">${meta.map(([label,value])=>`<div><dt>${h(label)}</dt><dd>${h(value.trim())}</dd></div>`).join('')}</dl>`:''}<p class="desc">${h(get('desc'))}</p><small>${h(g.path)}</small></div></div>
 <div class="actions game-actions"><button data-a="toggle">${selected.has(g.path)?t('Снять выбор','Deselect'):t('Выбрать','Select')}</button><button class="primary" data-a="single">${icon('download')}${t('Скачать','Download')}</button></div>`,true)
 if(tags.length&&!['video','magazine'].includes(tags[0]))preview(tags[0])
 if(manual){
  const panel=el('.manual-panel')
  const [view,save]=panel.querySelectorAll('button')
  view.onclick=()=>loadManual(panel,manual,'view')
  save.onclick=()=>loadManual(panel,manual,'save')
  if(openManual){view.focus();panel.scrollIntoView({block:'nearest'})}
 }
}
function label(k:string){
 if(k==='box')return t('Обложка (Recalbox)','Box (Recalbox)')
 if(k==='logo')return t('Логотип','Logo')
 if(k==='maps')return t('Карты','Maps')
 if(k==='tips')return t('Советы','Tips')
 const dict:Record<string,string>={image:'Изображение',boxart:'Обложка',screenshot:'Скриншот',video:'Видео',manual:'Руководство',marquee:'Баннер',fanart:'Фон',thumbnail:'Миниатюра',cartridge:'Картридж',boxback:'Оборот',titleshot:'Заставка',map:'Карта',wheel:'Логотип',mix:'Коллаж',bezel:'Рамка',magazine:'Журнал'}
 return ru?dict[k]||k:k[0].toUpperCase()+k.slice(1)
}
async function readManualFile(cat:Catalog,p:string,signal:AbortSignal){
 const filename=p
 const pdf=/[.]pdf$/i.test(filename), max=128*1024*1024
 if(!pdf&&!/[.]txt$/i.test(filename))fail(t('Поддерживаются руководства PDF и TXT','Manuals must be PDF or TXT'))
 const res=await cat.s.retrieve(cat.base+p,signal,max)
 if(Number(res.headers.get('content-length'))>max){await res.body?.cancel();fail(t('Руководство превышает 128 МиБ','Manual exceeds 128 MiB'))}
 if(!res.body||/text\/html/i.test(res.headers.get('content-type')||'')){await res.body?.cancel();return fail(t('Руководство недоступно','Manual unavailable'))}
 const reader=res.body.getReader(), chunks:Uint8Array[]=[]
 let size=0
 try{
  for(;;){
   const {value,done}=await reader.read()
   if(done)break
   size+=value.length
   if(size>max){await reader.cancel();fail(t('Руководство превышает 128 МиБ','Manual exceeds 128 MiB'))}
   chunks.push(value)
  }
 }finally{reader.releaseLock()}
 signal.throwIfAborted()
 if(!size)fail(t('Руководство недоступно','Manual unavailable'))
 const blob=makeBlob(chunks,pdf?'application/pdf':'text/plain')
 if(pdf&&!new TextDecoder().decode(await blob.slice(0,1024).arrayBuffer()).includes('%PDF-'))fail(t('Некорректный PDF','Invalid PDF'))
 return blob
}
let previewToken=0, manualRequest:AbortController|undefined,manualUrl='', activeImageGallery:HTMLDialogElement|undefined
function resetMediaPreview(){
 previewToken++;manualRequest?.abort();manualRequest=undefined
 if(manualUrl){const old=manualUrl;manualUrl='';window.setTimeout(()=>URL.revokeObjectURL(old),60000)}
}
async function loadManual(panel:HTMLElement,p:string,action:'view'|'save'){
 const cat=cur
 if(!cat||!panel.isConnected||manualRequest)return
 const status=panel.querySelector<HTMLElement>('.manual-status')!
 const buttons=panel.querySelectorAll('button')
 // Reserve the tab during the click so the browser permits async file loading.
 const tab=action==='view'?window.open('about:blank','_blank'):null
 if(action==='view'&&!tab){status.textContent=t('Разрешите открытие новой вкладки или скачайте руководство.','Allow pop-ups or download the manual.');return}
 if(tab){tab.opener=null;tab.document.body.textContent=t('Загрузка руководства…','Loading manual…')}
 const controller=new AbortController();manualRequest=controller
 const signal=controller.signal
 const closePending=()=>{if(tab&&!tab.closed)tab.close()}
 signal.addEventListener('abort',closePending,{once:true})
 buttons.forEach(b=>b.disabled=true)
 status.textContent=t('Загрузка руководства…','Loading manual…')
 try{
  if(!manualUrl){
   const blob=await readManualFile(cat,p,signal)
   signal.throwIfAborted()
   manualUrl=URL.createObjectURL(blob)
  }
  if(tab){if(!tab.closed)tab.location.replace(manualUrl)}
  else{
   const link=document.createElement('a')
   link.href=manualUrl;link.download=leaf(p);panel.append(link);link.click();link.remove()
  }
  status.textContent=''
 }catch(e){closePending();if(!signal.aborted)status.textContent=errorText(e)}
 finally{
  signal.removeEventListener('abort',closePending)
  buttons.forEach(b=>b.disabled=false)
  if(manualRequest===controller)manualRequest=undefined
 }
}
async function preview(k:string,restoreFocus=false){
 const host=el('#preview'),cat=cur,game=detail
 if(!host||!cat||!game)return
 const p=mediaPath(game.node,k);if(!p)return
 const token=++previewToken,alive=()=>token===previewToken&&host.isConnected
 host.innerHTML=icon('loader-circle')
 try{
  if(cat.s.remote&&k==='magazine'&&!/\.(pdf|txt)$/i.test(p))fail(t('Неподдерживаемый формат журнала','Unsupported magazine format'))
  const url=await cat.s.link(cat.base+p)
  if(!alive())return
  if(k==='magazine'){host.innerHTML=`<a href="${h(url)}" target="_blank" rel="noopener noreferrer">${icon('external-link')}${h(leaf(p))}</a>`;return}
  const elem=document.createElement(k==='video'?'video':'img');elem.src=url;elem.setAttribute('referrerpolicy','no-referrer')
  elem.onerror=()=>{if(alive())host.textContent=t('Файл недоступен','File unavailable')}
  if(elem instanceof HTMLVideoElement){elem.controls=true;elem.playsInline=true;elem.preload='metadata';host.replaceChildren(elem);return}
  elem.alt=''
  if(!/[.](png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(p)){host.replaceChildren(elem);return}
  const button=document.createElement('button');button.type='button';button.className='zoom-trigger';button.dataset.a='imagezoom:'+k
  button.setAttribute('aria-label',t('Открыть изображение на весь экран','Open image full screen'))
  button.append(elem);host.replaceChildren(button)
  if(restoreFocus)button.focus({preventScroll:true})
 }catch(e){if(alive())host.textContent=errorText(e)}
}
function showImageGallery(k:string){
 const game=detail,cat=cur,host=el('#preview')
 if(!game||!cat||!host||activeImageGallery?.open)return
 const choices=galleryImages(game);if(!choices.length)return
 const initialPath=mediaPath(game.node,k)
 let i=Math.max(0,choices.findIndex(kind=>mediaPath(game.node,kind)===initialPath)),serial=0
 const box=document.createElement('dialog');activeImageGallery=box;box.className='image-gallery'
 box.setAttribute('aria-label',t('Просмотр изображений','Image viewer'))
 box.innerHTML=`<div class="gallery-head"><div class="gallery-caption" role="status"></div><button type="button" class="square gallery-close" autofocus aria-label="${t('Закрыть','Close')}">${icon('x')}</button></div><div class="gallery-stage"></div>${choices.length>1?`<div class="gallery-nav"><button type="button" class="square gallery-prev" aria-label="${t('Предыдущее','Previous')}">${icon('arrow-left')}</button><button type="button" class="square gallery-next" aria-label="${t('Следующее','Next')}">${icon('arrow-right')}</button></div>`:''}`
 const stage=box.querySelector<HTMLElement>('.gallery-stage')!, caption=box.querySelector<HTMLElement>('.gallery-caption')!
 async function show(){
  const req=++serial,kind=choices[i]
  caption.textContent=label(kind)+' · '+(i+1)+' / '+choices.length
  stage.textContent=t('Загрузка изображения…','Loading image…')
  const valid=()=>box.open&&req===serial
  try{
   const url=await cat!.s.link(cat!.base+mediaPath(game!.node,kind))
   if(!valid())return
   const image=document.createElement('img');image.alt=label(kind);image.referrerPolicy='no-referrer';image.draggable=false
   image.onload=()=>{if(valid())stage.replaceChildren(image)}
   image.onerror=()=>{if(valid())stage.textContent=t('Не удалось загрузить изображение','Image could not be loaded')}
   image.src=url
  }catch(e){if(valid())stage.textContent=errorText(e)}
 }
 function step(delta:number){if(choices.length<2)return;i=galleryIndex(i,delta,choices.length);void show()}
 box.querySelector<HTMLButtonElement>('.gallery-close')!.onclick=()=>box.close()
 const prev=box.querySelector<HTMLButtonElement>('.gallery-prev'),next=box.querySelector<HTMLButtonElement>('.gallery-next')
 if(prev)prev.onclick=()=>step(-1)
 if(next)next.onclick=()=>step(1)
 box.addEventListener('keydown',e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();step(e.key==='ArrowLeft'?-1:1)}})
 let touch:{x:number,y:number,id:number}|undefined
 stage.addEventListener('pointerdown',e=>{if(e.isPrimary&&e.pointerType!=='mouse'){touch={x:e.clientX,y:e.clientY,id:e.pointerId};stage.setPointerCapture(e.pointerId)}})
 stage.addEventListener('pointercancel',()=>{touch=undefined})
 stage.addEventListener('pointerup',e=>{
  if(!touch||touch.id!==e.pointerId)return
  const dx=e.clientX-touch.x,dy=e.clientY-touch.y;touch=undefined
  if(Math.abs(dx)>=45&&Math.abs(dx)>Math.abs(dy)*1.3)step(dx<0?1:-1)
 })
 const trigger=document.activeElement
 box.addEventListener('close',()=>{
  serial++;box.remove();if(activeImageGallery===box)activeImageGallery=undefined
  if(!modal.open||!host.isConnected||detail!==game||cur!==cat)return
  if(mediaPath(game.node,choices[i])===initialPath&&trigger instanceof HTMLElement&&trigger.isConnected)trigger.focus({preventScroll:true})
  else void preview(choices[i],true)
 },{once:true})
 document.body.append(box);box.showModal();void show()
}
let batch:Game[]=[]
const profiles=['universal','Batocera','KNULLI','RetroBat','RetroPie','legacy','recalbox','ROCKNIX','ArkOS','OnionOS','NextUI','muOS','AmberELEC','EmuELEC','spruceOS']
const usesLayout=(profile:string)=>profile==='NextUI'||profile==='muOS'
const usesMiyooList=(profile:string)=>profile==='OnionOS'||profile==='spruceOS'
const listName=(profile:string)=>usesLayout(profile)?'':usesMiyooList(profile)?'miyoogamelist.xml':'gamelist.xml'
const muosCatalogues=['Nintendo NES - Famicom','Nintendo SNES - SFC','Nintendo Game Boy','Nintendo Game Boy Color',
 'Nintendo Game Boy Advance','Nintendo N64','Nintendo DS','Nintendo Famicom Disk System',
 'Sega Mega Drive - Genesis','Sega Saturn','Sega SG-1000','Sony PlayStation','SNK Neo Geo']
const fileStem=(p:string)=>leaf(p).replace(/\.[^.]+$/,'')
const gameDescription=(g:Game)=>g.node.querySelector('desc')?.textContent?.trim()||''
function safeCatalogue(s:string){
 return Boolean(s&&s.length<=100&&!/[<>:"/\\|?*\x00-\x1f]/.test(s)&&!/[. ]$/.test(s)&&
  !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(s))
}
function profileName(p:string){
 if(p==='universal')return t('Универсальный','Universal')
 if(p==='legacy')return t('Recalbox до 10.1','Recalbox before 10.1')
 if(p==='ArkOS')return 'ArkOS / dArkOS'
 if(p==='spruceOS')return 'spruceOS 4.x'
 return p==='recalbox'?'Recalbox 10.1':p
}
const artSources=['image','screenshot','boxart','box','thumbnail','mix','titleshot']
const standard='image thumbnail marquee wheel boxart boxback cartridge titleshot fanart mix map bezel video manual magazine'.split(' ')
const targets:Record<string,string[]>={
 universal:media,legacy:['image','thumbnail','video'],RetroPie:['image','thumbnail','marquee','video'],
 recalbox:['image','box','logo','video','manual','maps','tips'],
 ROCKNIX:standard.filter(k=>k!=='bezel'),ArkOS:['image','thumbnail','marquee','video'],
 OnionOS:['image','manual'],NextUI:['image'],muOS:['image','screenshot','description','manual'],spruceOS:['image']
}
function profileKinds(p:string){return targets[p]||standard}
function mediaKey(p:string){return p==='universal'?'downloadMedia':'downloadMedia.'+p}
function preferences(p:string){
 const saved=read<unknown>(mediaKey(p),['image'])
 return new Set(Array.isArray(saved)?profileKinds(p).filter(k=>saved.includes(k)):['image'])
}
type ExportOptions={profile:string,art:string,kinds:string[],catalogue?:string}
type Assets=Map<string,string[]>
function assetsFor(g:Game){
 const assets:Assets=new Map()
 for(const child of g.node.children){
  if(child.tagName==='maps'&&child.childElementCount){
   const paths=[...child.children].filter(m=>m.tagName==='map').map(m=>path(m.getAttribute('path')||'')).filter(Boolean)
   if(paths.length)assets.set('maps',paths)
   continue
  }
  if(!media.includes(child.tagName)||child.childElementCount)continue
  const p=path(child.textContent||'')
  if(!p)continue
  const values=assets.get(child.tagName)||[]
  if(!values.includes(p))values.push(p)
  assets.set(child.tagName,values)
 }
 return assets
}
// Source priorities apply per game. An explicit art choice falls back to the original image.
function resolveMedia(assets:Assets,profile:string,art:string,key:string):string[]{
 if(profile==='universal')return assets.get(key)||[]
 const aliases:Record<string,string[]>={
  image:[art,'image','screenshot','mix','boxart','box','thumbnail','titleshot'],
  box:['box','boxart','thumbnail'],boxart:['boxart'],thumbnail:['thumbnail','box'],
  logo:['logo','marquee','wheel'],marquee:['marquee','logo','wheel'],
  maps:['maps','map'],map:['map','maps']
 }
 if(['legacy','RetroPie','ArkOS','ROCKNIX','AmberELEC','EmuELEC'].includes(profile))aliases.thumbnail=['thumbnail','boxart','box']
 if(usesMiyooList(profile)||usesLayout(profile))aliases.image=[art,'boxart','box','thumbnail','image','screenshot','mix','titleshot']
 for(const source of aliases[key]||[key]){
  const values=assets.get(source)
  if(!values)continue
  if(profile==='recalbox'&&key==='manual'&&!/\.pdf$/i.test(values[0]))continue
  if(usesMiyooList(profile)||usesLayout(profile)){
   const supported=values.find(p=>key==='manual'?(profile==='muOS'?/\.txt$/i:/\.pdf$/i).test(p):/\.(png|jpe?g|jfif|webp|gif|bmp|avif)$/i.test(p))
   if(supported)return [supported]
   continue
  }
  return key==='maps'?values:[values[0]]
 }
 return []
}
function profileLabel(p:string,k:string){
 if(k==='box'&&p==='recalbox')return t('Обложка','Box art')
 if(k==='marquee'&&['RetroPie','ArkOS','ROCKNIX','AmberELEC','EmuELEC'].includes(p))return label('logo')
 if((k==='image'&&(usesMiyooList(p)||usesLayout(p)))||(k==='thumbnail'&&['ROCKNIX','AmberELEC','EmuELEC'].includes(p)))return t('Обложка','Cover art')
 if(k==='description')return t('Описание','Description')
 if(k==='manual'&&p==='muOS')return t('Руководство (TXT)','Manual (TXT)')
 return label(k)
}
function download(games:Game[]){
 batch=games
 const saved=read<string>('profile','universal')
 const initial=profiles.includes(saved)?saved:'universal'
 const sources=games.map(assetsFor)
 const option=(value:string,name:string)=>`<option value="${value}">${h(name)}</option>`
 popup(t('Скачать','Download')+' · '+count(games.length),`<div class="export-fields">
 <label>${t('Система для скачивания','Download for')}<select id="target-os">${profiles.map(p=>option(p,profileName(p))).join('')}</select></label>
 <label hidden>${t('Основное изображение','Main image')}<select id="art-source"></select></label>
 <label hidden>${t('Каталог системы в muOS','muOS system catalogue')}<select id="muos-catalogue">
 ${option('',t('Выберите систему','Choose a system'))}${muosCatalogues.map(c=>option(c,c)).join('')}${option('custom',t('Другая папка…','Other folder…'))}</select></label>
 <label hidden>${t('Точное имя папки в MUOS/info/catalogue','Exact folder name under MUOS/info/catalogue')}<input id="muos-custom" type="text" maxlength="100" autocomplete="off"></label></div>
 <b>${t('Включить в сборник','Include in collection')}</b><p id="export-summary"></p>
 <div class="checks" id="export-media"></div>
 <div class="actions"><button data-a="files">${t('По файлам','Individual files')}</button><button class="primary" data-a="zip">${icon('download')}${t('Скачать ZIP','Download ZIP')}</button></div>`)
 const target=el<HTMLSelectElement>('#target-os'),art=el<HTMLSelectElement>('#art-source'),checks=el('#export-media')
 const catalogue=el<HTMLSelectElement>('#muos-catalogue'),custom=el<HTMLInputElement>('#muos-custom')
 const savedCatalogue=cur?read<string>('muos.catalogue.'+id(cur.c),''):''
 catalogue.value=!savedCatalogue||muosCatalogues.includes(savedCatalogue)?savedCatalogue:'custom'
 if(catalogue.value==='custom')custom.value=savedCatalogue
 const showCatalogue=()=>{
  catalogue.parentElement!.hidden=target.value!=='muOS'
  custom.parentElement!.hidden=target.value!=='muOS'||catalogue.value!=='custom'
 }
 catalogue.onchange=()=>{catalogue.setCustomValidity('');showCatalogue()}
 custom.oninput=()=>custom.setCustomValidity('')
 target.value=initial
 const available=artSources.filter(k=>sources.some(s=>s.has(k)))
 art.innerHTML=option('auto',t('Автоматически','Automatic'))+available.map(k=>option(k,label(k))).join('')
 function renderOptions(){
  const p=target.value,selected=preferences(p)
  const xmlName=listName(p)
  el('#export-summary').textContent=xmlName?t('Игры, связанные диски и ','Games, linked discs and ')+xmlName:t('Игры и связанные диски','Games and linked discs')
  showCatalogue()
  const preferred=read<string>('art.'+p,'auto')
  art.value=available.includes(preferred)?preferred:'auto'
  art.parentElement!.hidden=p==='universal'||available.length<2
  const keys=profileKinds(p).filter(k=>(k==='description'?games.some(g=>gameDescription(g)):sources.some(s=>resolveMedia(s,p,art.value,k).length)))
  const paired=keys.includes('wheel')&&keys.includes('marquee')&&sources.every(s=>
   resolveMedia(s,p,art.value,'wheel')[0]===resolveMedia(s,p,art.value,'marquee')[0])
  const group=(k:string)=>paired&&k==='marquee'?['marquee','wheel']:[k]
  checks.innerHTML=keys.filter(k=>!paired||k!=='wheel').map(k=>`<label><input type="checkbox" name="media" value="${group(k).join(' ')}" ${group(k).some(tag=>selected.has(tag))?'checked':''}>${h(group(k).length>1?t('Логотип и баннер','Logo and marquee'):profileLabel(p,k))}</label>`).join('')
 }
 target.onchange=()=>{write('profile',target.value);renderOptions()}
 art.onchange=()=>{
  write('art.'+target.value,art.value)
  const image=checks.querySelector<HTMLInputElement>('input[value="image"]')
  if(image&&!image.checked)image.click()
 }
 checks.onchange=e=>{
  const input=e.target as HTMLInputElement
  const selected=preferences(target.value)
  for(const tag of input.value.split(' ')){
   if(input.checked)selected.add(tag);else selected.delete(tag)
  }
  write(mediaKey(target.value),[...selected])
 }
 renderOptions()
}
function refs(text:string,p:string){
 const ext=norm(p.split('.').pop()!),lines=text.replace(/^\uFEFF/,'').split(/\r?\n/).map(x=>x.trim()).filter(x=>x&&!x.startsWith('#'))
 const bad=()=>fail(t('Повреждён список дисков: ','Invalid disc list: ')+p)
 if(ext==='ccd')return [leaf(p).slice(0,-4)+'.img']
 if(ext==='m3u')return lines.length?lines:bad()
 if(ext==='cue'){
  const files=lines.filter(x=>/^FILE\s/i.test(x)).map(x=>{const m=x.match(/^FILE\s+(?:"([^"]+)"|(\S+))\s+\S+$/i);return m?m[1]||m[2]:bad()})
  return files.length?files:bad()
 }
 const n=Number(lines.shift());if(!n||lines.length!==n)bad()
 return lines.map((x,i)=>{const m=x.match(/^(\d+)\s+\d+\s+\d+\s+\d+\s+(?:"([^"]+)"|(\S+))\s+\d+$/);return m&&Number(m[1])===i+1?m[2]||m[3]:bad()})
}
const commonFields='name sortname desc rating releasedate developer publisher genre players'.split(' ')
const extendedFields='family genres arcadesystemname crc32 md5 lang region kidgame'.split(' ')
function exportGame(doc:XMLDocument,g:Game,options:ExportOptions,index:number){
 const {profile,art,kinds}=options,assets=assetsFor(g)
 const node=doc.importNode(g.node,true),paths=new Map<string,string>()
 const universal=profile==='universal'
 const extended=profileKinds(profile)===standard||profile==='ROCKNIX'
 if(usesMiyooList(profile)){
  const item=doc.createElement('game')
  const field=(tag:string,value:string)=>{
   const el=doc.createElement(tag);el.textContent=value;item.append(el)
  }
  field('path','./'+g.path)
  field('name',g.name)
  const stem=g.path.replace(/\.[^/.]+$/,'')
  if(kinds.includes('image')){
   const [file]=resolveMedia(assets,profile,art,'image')
   if(file){
    const dest='Imgs/'+stem+'.png'
    field('image','./'+dest)
    paths.set(dest,file)
   }
  }
  if(profile==='OnionOS'&&kinds.includes('manual')){
   const [file]=resolveMedia(assets,profile,art,'manual')
   if(file)paths.set('Manuals/'+stem+'.pdf',file)
  }
  doc.documentElement.append(item)
  return paths
 }
 for(const child of [...node.children]){
  const k=child.tagName
  if(k==='path'||media.includes(k)){child.remove();continue}
  if(universal)continue
  if(!commonFields.includes(k)&&!(extended&&extendedFields.includes(k))&&!(k==='kidgame'&&['RetroPie','ArkOS'].includes(profile))){
   child.remove();continue
  }
  if(k==='players'&&['RetroPie','ArkOS'].includes(profile)){
   const range=child.textContent?.trim().match(/^(?:\d+\s*[-–]\s*)?(\d+)$/)
   if(range)child.textContent=range[1];else child.remove()
  }
 }
 const rom=doc.createElement('path')
 rom.textContent='./'+g.path
 node.prepend(rom)
 for(const key of kinds){
  const files=resolveMedia(assets,profile,art,key)
  if(key==='maps'&&files.length){
   const maps=doc.createElement('maps')
   const original=[...g.node.querySelectorAll('maps > map')]
   const relocate=profile==='recalbox'&&files.some(f=>folder(f)!==folder(files[0]))
   files.forEach((file,i)=>{
    const dest=relocate?'media/maps/ssc-'+index+'-'+i+'-'+leaf(file):file
    const map=doc.createElement('map')
    const title=original.find(m=>path(m.getAttribute('path')||'')===file)?.getAttribute('title')||leaf(file).replace(/\.[^.]+$/,'')
    map.setAttribute('title',title.replaceAll('|',' '))
    map.setAttribute('path','./'+dest)
    maps.append(map);paths.set(dest,file)
   })
   node.append(maps)
   continue
  }
  for(const file of files){
   const tag=doc.createElement(key)
   tag.textContent='./'+file
   node.append(tag);paths.set(file,file)
  }
 }
 doc.documentElement.append(node)
 return paths
}
type Planned={name:string,size:number,url:string,png?:'onion'|'layout',renamed?:boolean,text?:string,open?:(signal:AbortSignal,max?:number)=>Promise<Response>}
async function plan(cat:Catalog,games:Game[],options:ExportOptions,signal:AbortSignal){
 const doc=document.implementation.createDocument('','gameList')
 const {profile,art,kinds}=options,outputName=listName(profile),miyoo=usesMiyooList(profile)
 const next=profile==='NextUI',muos=profile==='muOS',catalogue=options.catalogue||''
 if(muos&&!safeCatalogue(catalogue))fail(t('Укажи папку каталога muOS','Choose a muOS catalogue folder'))
 const muRoot='MUOS/info/catalogue/'+catalogue+'/'
 const origins=new Map<string,string>(),files=new Map<string,Planned>(),visiting=new Set<string>()
 const s=new Source(cat.c.url,signal,cat.c.zip,cat.c.localFile)
 s.files=cat.s.files;s.remote=cat.s.remote
 async function add(p:string,dest=p,png?:Planned['png']){
  signal.throwIfAborted()
  if(!path(p)||!path(dest)||visiting.has(p)||visiting.size>32||norm(p)==='gamelist.xml'||norm(dest)===outputName)fail(t('Некорректная ссылка: ','Invalid reference: ')+p)
  const key=miyoo||usesLayout(profile)?norm(dest):dest
  const prior=origins.get(key)
  if(prior&&(prior!==p||!files.has(dest)))fail(t('Совпадают имена файлов: ','File name collision: ')+dest)
  if(files.has(dest))return
  origins.set(key,p)
  visiting.add(p)
  el('#status').textContent=p
  const info=await s.lookup(cat.base+p)
  if(!info||info.type!=='file')throw Error(t('Не найден файл: ','Missing file: ')+p)
  const url=s.remote?'':await s.link(info.path)
  if(/\.(m3u|gdi|ccd|cue)$/i.test(p)){
   const content=s.remote?await s.read(info.path,signal,MiB):await textFile(url,signal,MiB)
   for(const name of refs(content,p)){
    const rel=path(name);if(!rel)fail(t('Недоступный путь: ','Invalid path: ')+name)
    await add(folder(p)+rel,folder(dest)+rel)
   }
   if(/\.ccd$/i.test(p)){const sub=p.slice(0,-4)+'.sub';if(await s.lookup(cat.base+sub))await add(sub,folder(dest)+leaf(sub))}
  }
  visiting.delete(p);files.set(dest,{name:dest,size:info.size||0,url,png,open:s.remote?(signal,max)=>s.retrieve(info.path,signal,max):undefined,renamed:miyoo&&dest!==p})
 }
 for(const [index,game] of games.entries()){
  const stem=fileStem(game.path),relative=folder(game.path)
  const multi=next&&/\.m3u$/i.test(game.path)
  // NextUI auto-launches a playlist when its stem matches the containing folder.
  const inside=multi&&leaf(relative.slice(0,-1))===stem
  const destination=muos?'ROMS/'+catalogue+'/'+game.path:
   multi&&!inside?relative+stem+'/'+leaf(game.path):game.path
  await add(game.path,destination)
  if(next||muos){
   const assets=assetsFor(game)
   for(const kind of kinds){
    if(muos&&kind==='description'){
     const description=gameDescription(game)
     if(!description)continue
     const dest=muRoot+'text/'+stem+'.txt',key=norm(dest)
     if(origins.has(key))fail(t('Совпадают имена файлов: ','File name collision: ')+dest)
     origins.set(key,game.path)
     files.set(dest,{name:dest,size:new TextEncoder().encode(description).byteLength,url:'',text:description})
     continue
    }
    const [file]=resolveMedia(assets,profile,art,kind)
    if(!file)continue
    const dest=next?(inside?folder(relative.slice(0,-1)):relative)+'.media/'+stem+'.png':
     kind==='manual'?muRoot+'manual/'+stem+'.txt':muRoot+(kind==='image'?'box/':'preview/')+stem+'.png'
    await add(file,dest,kind==='manual'?undefined:'layout')
    if(kind==='manual')files.get(dest)!.renamed=true
   }
  }else{
   for(const [dest,p] of exportGame(doc,game,options,index))await add(p,dest,miyoo&&dest.startsWith('Imgs/')?(profile==='OnionOS'?'onion':'layout'):undefined)
  }
 }
 signal.throwIfAborted()
 return {files:[...files.values()],outputName,xml:outputName?new TextEncoder().encode('<?xml version="1.0" encoding="UTF-8"?>\n'+new XMLSerializer().serializeToString(doc)):new Uint8Array()}
}
declare const fflate:{Zip:new(cb:(err:Error|null,chunk:Uint8Array,last:boolean)=>void)=>{add:(entry:ZipEntry)=>void,end:()=>void},ZipPassThrough:new(n:string)=>ZipEntry}
type ZipEntry={push:(data:Uint8Array,final?:boolean)=>void}
type Output={write:(chunk:Uint8Array)=>Promise<void>,close:()=>Promise<void>,abort:()=>Promise<void>}
const makeBlob=(chunks:Uint8Array[],type:string)=>new Blob(chunks as BlobPart[],{type})
function saveBlob(blob:Blob,name:string){
 const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),60000)
}
function setZipProgress(current:number,total:number,name:string,bytes:number){
 const count=el('#file-progress-count'),label=current+t(' из ',' of ')+total
 if(count.textContent!==label)count.textContent=label
 const path=el('#status')
 if(path.textContent!==name)path.textContent=name
 const size=el('#file-progress-size'),value=bytes?(bytes/1048576).toFixed(1)+t(' МиБ',' MiB'):''
 if(size.textContent!==value)size.textContent=value
}
async function exportBlob(file:Planned,signal:AbortSignal){
 if(file.text!==undefined)return new Blob([file.text],{type:'text/plain;charset=utf-8'})
 const max=(file.png?32:128)*1048576
 const res=await (file.open?file.open(signal,max):request(file.url,signal))
 if(!res.body||/text\/html/i.test(res.headers.get('content-type')||''))fail(t('Не удалось получить файл: ','Could not read file: ')+file.name)
 if(Number(res.headers.get('content-length'))>max||file.size>max){
  await res.body!.cancel()
  fail(t('Слишком большой файл: ','File too large: ')+file.name)
 }
 const rd=res.body!.getReader(),chunks:Uint8Array[]=[]
 let size=0
 for(;;){
  const {value,done}=await rd.read()
  if(done)break
  size+=value.length
  if(size>max){await rd.cancel();fail(t('Слишком большой файл: ','File too large: ')+file.name)}
  chunks.push(value)
 }
 if(!size||(file.size&&size!==file.size))fail(t('Неполный файл: ','Incomplete file: ')+file.name)
 if(!file.png)return makeBlob(chunks,/\.txt$/i.test(file.name)?'text/plain':'application/pdf')
 const bitmap=await createImageBitmap(makeBlob(chunks,res.headers.get('content-type')||'application/octet-stream')).catch(()=>
  fail(t('Не удалось преобразовать обложку в PNG: ','Could not convert cover to PNG: ')+file.name))
 try{
  signal.throwIfAborted()
  const canvas=document.createElement('canvas'),scale=Math.min(1,(file.png==='onion'?250:1024)/bitmap.width,(file.png==='onion'?360:1024)/bitmap.height)
  canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale))
  canvas.getContext('2d')!.drawImage(bitmap,0,0,canvas.width,canvas.height)
  const png=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/png'))
  signal.throwIfAborted()
  return png||fail(t('Не удалось сохранить обложку: ','Could not save cover: ')+file.name)
 }finally{bitmap.close()}
}
async function pack(files:Planned[],xml:Uint8Array,outputName:string,name:string,signal:AbortSignal,writer?:Output){
 const chunks:Uint8Array[]=[],max=writer?3900*1048576:180*1048576
 const tooBig=()=>fail(t('Сборник слишком большой для ZIP в этом браузере. Выберите «По файлам».','Collection too large for this browser. Choose individual files.'))
 if(files.length>60000||files.reduce((sum,f)=>sum+(f.png?0:f.size),0)+xml.length>max)tooBig()
 let size=0,flush=Promise.resolve()
 const zip=new fflate.Zip((err,chunk)=>{if(err)throw err;size+=chunk.length;if(size>max)tooBig()
  if(writer)flush=flush.then(()=>writer.write(chunk));else chunks.push(chunk)})
 if(outputName){const list=new fflate.ZipPassThrough(outputName);zip.add(list);list.push(xml,true);await flush}
 for(const [i,file] of files.entries()){
  signal.throwIfAborted()
  setZipProgress(i+1,files.length,file.name,0)
  if(file.png||file.text!==undefined){
   const data=new Uint8Array(await (await exportBlob(file,signal)).arrayBuffer())
   signal.throwIfAborted()
   const entry=new fflate.ZipPassThrough(file.name);zip.add(entry);entry.push(data,true);await flush
   continue
  }
  const res=await (file.open?file.open(signal,max):request(file.url,signal))
  if(!res.body||/text\/html/i.test(res.headers.get('content-type')||''))throw Error(file.name)
  const rd=res.body.getReader(),entry=new fflate.ZipPassThrough(file.name);zip.add(entry)
  let n=0
  for(;;){
   const {value,done}=await rd.read()
   if(done)break
   n+=value.length
   if(value.length+size>max){await rd.cancel();tooBig()}
   entry.push(value);await flush
   signal.throwIfAborted()
   setZipProgress(i+1,files.length,file.name,n)
  }
  if(!n||(file.size&&n!==file.size))throw Error(t('Неполный файл: ','Incomplete file: ')+file.name)
  entry.push(new Uint8Array(),true);await flush
 }
 zip.end();await flush;signal.throwIfAborted()
 if(writer)await writer.close();else saveBlob(makeBlob(chunks,'application/zip'),name)
}
let xmlOut=new Uint8Array() as Uint8Array, xmlOutName='gamelist.xml', individualFiles:Planned[]=[]
async function saveExportFile(index:number,button:HTMLButtonElement){
 const file=individualFiles[index],signal=task?.signal
 if(!file||!signal||button.disabled)return
 button.disabled=true
 try{
  if(file.open&&!file.png&&file.size>128*MiB&&typeof (window as any).showSaveFilePicker==='function'){
   const handle=await (window as any).showSaveFilePicker({suggestedName:leaf(file.name)})
   const response=await file.open(signal)
   const writer=await handle.createWritable()
   await response.body!.pipeTo(writer,{signal})
  }else{
   const blob=await exportBlob(file,signal)
   signal.throwIfAborted()
   saveBlob(blob,leaf(file.name))
  }
 }catch(e){if(!signal.aborted&&(e as Error).name!=='AbortError')say(errorText(e))}
 finally{button.disabled=false}
}
async function prepare(asZip:boolean){
 const cat=cur!,kinds=[...modal.querySelectorAll<HTMLInputElement>('input[name=media]:checked')].flatMap(e=>e.value.split(' '))
 const profile=el<HTMLSelectElement>('#target-os').value
 let catalogue=''
 if(profile==='muOS'){
  const select=el<HTMLSelectElement>('#muos-catalogue'),custom=el<HTMLInputElement>('#muos-custom'),isCustom=select.value==='custom'
  catalogue=isCustom?custom.value.trim():select.value
  if(!safeCatalogue(catalogue)){
   const field=isCustom?custom:select
   field.setCustomValidity(t('Укажите точное имя папки каталога muOS','Enter the exact muOS catalogue folder name'))
   field.reportValidity();return
  }
  write(cat.c.localFile?'muos.catalogue.local':'muos.catalogue.'+id(cat.c),catalogue)
 }
 const options={profile,art:el<HTMLSelectElement>('#art-source').value,kinds,catalogue}
 const name=cat.title.replace(/[^\p{L}\p{N} _-]/gu,'_')+'.zip'
 const sig=busy(t('Проверка файлов','Checking files'),true)
 let writer:Output|undefined
 try{
  if(asZip&&'showSaveFilePicker' in window){
   const handle=await (window as any).showSaveFilePicker({suggestedName:name})
   writer=await handle.createWritable()
  }
  const {files,xml,outputName}=await plan(cat,batch,options,sig)
  if(asZip){
   el('#modal-title').textContent=t('Создание ZIP','Creating ZIP')
   await pack(files,xml,outputName,name,sig,writer);cancel();say(t('ZIP сформирован','ZIP prepared'))
  }else{
   xmlOut=xml;xmlOutName=outputName;individualFiles=files
   popup(t('Сохранить файлы','Save files'),(outputName?`<button data-a="xml">${icon('download')}${h(outputName)}</button>`:'')+files.map((f,i)=>f.open||f.renamed||f.png||f.text!==undefined?
    `<button type="button" class="file" data-a="export-file:${i}">${icon('download')}${h(f.name)}</button>`:
    `<a class="file" target="_blank" rel="noopener noreferrer" href="${h(f.url)}">${icon('download')}${h(f.name)}</a>`).join(''))
  }
 }catch(e){await writer?.abort().catch(()=>{});if(!sig.aborted){if((e as Error).name==='AbortError')cancel();else errorPopup(e)}}
}
document.onchange=e=>{const input=e.target as HTMLInputElement
 if(input.dataset.index){const p=shown[+input.dataset.index].path;input.checked?selected.add(p):selected.delete(p);bar()}}
document.onclick=async e=>{
 const target=(e.target as Element).closest<HTMLElement>('[data-a]');if(!target)return
 const [action,arg]=target.dataset.a!.split(':'),c=cur
 switch(action){
  case 'theme':dark=!dark;write('dark',dark);chrome(true);break
  case 'lang':ru=!ru;write('ru',ru);if(c)catalog();else{const u=el<HTMLInputElement>('#url').value;home();el<HTMLInputElement>('#url').value=u}break
  case 'paste':try{el<HTMLInputElement>('#url').value=await navigator.clipboard.readText()}catch{el('#url').focus();say(t('Вставьте ссылку вручную','Paste your link manually'))}break
  case 'close':cancel();break
  case 'local-zip':el<HTMLInputElement>('#local-zip').click();break
  case 'choose':{const k=choices[+arg];if(k)openURL(k.url,k);break}
  case 'saved':{const k=saved[+arg];openURL(k.url,k);break}
  case 'watch':watch();break
  case 'home':
   if(e.button!==0||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey)break
   e.preventDefault()
   if(cur&&history.state?.catalog)history.back()
   else if(cur){cancel();home()}
   else scrollTo(0,0)
   break
  case 'back':history.back();break
  case 'refresh':if(c)openURL(c.c.url,c.c);break
  case 'edit':edit(+arg);break
  case 'save':if(c&&!c.c.localFile){
   const old=findSaved(c.c);if(old){edit(saved.indexOf(old));break}
   const book={...c.c,title:c.title,count:c.games.length,stamp:Date.now(),changes:0}
   saved.push(book);snapshot(book,c.games);catalog();say(t('Добавлено в «Мои сборники»','Collection saved'))
  }break
  case 'rename':case 'delete':{
   const s=saved[editing]
   if(action==='delete'){
    if(!confirm(t('Удалить закладку?','Delete bookmark?')))break
    saved.splice(editing,1);write('seen.'+id(s),[])
   }else{s.title=el<HTMLInputElement>('#rename').value.trim()||s.title;if(c)c.title=s.title}
   write('saved',saved);cancel();c?catalog():home();break}
  case 'seen':if(c){const s=findSaved(c.c);if(s)snapshot(s,c.games,true);catalog()}break
  case 'new':onlyNew=!onlyNew;catalog();break
  case 'grid':case 'list':grid=action==='grid';write('grid',grid);catalog();break
  case 'more':more();break
  case 'game':showGame(shown[+arg]);break
  case 'game-manual':showGame(shown[+arg],true);break
  case 'media':preview(arg);break
  case 'imagezoom':showImageGallery(arg);break
  case 'toggle':if(detail){const p=detail.path;selected.has(p)?selected.delete(p):selected.add(p);cancel();bar()}break
  case 'clear':selected.clear();bar();break
  case 'single':if(detail)download([detail]);break
  case 'download':if(c)download(c.games.filter(g=>selected.has(g.path)));break
  case 'zip':case 'files':prepare(action==='zip');break
  case 'xml':saveBlob(makeBlob([xmlOut],'application/xml'),xmlOutName);break
  case 'export-file':await saveExportFile(+arg,target as HTMLButtonElement);break
 }
}
window.onpopstate=()=>{cancel();home()}
modal.onclose=()=>{if(!modal.open){activeImageGallery?.close();resetMediaPreview();modal.replaceChildren()}}
home()
