const {promisify} = require('node:util');
module.exports = function storage(envId) {
  let ready;
  async function connect() {
    const Manager = require('@cloudbase/manager-node');
    const storage = new Manager({envId,region:'ap-shanghai',timeout:30000}).storage;
    await storage.environment.lazyInit();
    const config = storage.getStorageConfig();
    if (config.env !== envId) throw new Error('environment');
    const cos = storage.getCos(), signer = storage.getCos();
    signer.options.Domain = '{Bucket}.cos.{Region}.myqcloud.com';
    signer.options.Protocol = 'https:';
    const key = path => [config.basePath,path].filter(Boolean).join('/').replace(/^\/+/,'').replace(/\/{2,}/g,'/');
    const location = {Bucket:config.bucket,Region:config.region};
    const source = (id,i) => ({...location,Key:key('admin-backups/mobile/'+id+'/'+i)});
    const call = (method,params) => promisify(cos[method]).call(cos,params);
    async function verify(id,i,size) {
      const info = await call('headObject',source(id,i));
      if (Number(info.headers['content-length']) !== size || !info.headers.etag) throw new Error('size');
      return info.headers.etag;
    }
    return {
      verify,
      async sign(id,i,size,ttl) {
        const result = await promisify(signer.getObjectUrl).call(signer,{...source(id,i),Method:'PUT',Expires:Math.max(1,Math.floor(ttl/1000)),
          Headers:{'x-cos-forbid-overwrite':'true','content-length':String(size)}});
        if (!result.Url.startsWith('https://'+config.bucket+'.cos.'+config.region+'.myqcloud.com/')) throw new Error('signing');
        return result.Url;
      },
      async chunk(id,i,offset,size) {
        const end = Math.min(size,offset+256*1024)-1;
        const {Body} = await call('getObject',{...source(id,i),Range:'bytes='+offset+'-'+end});
        if (Body.length !== end-offset+1) throw new Error('chunk');
        return Body.toString('base64');
      },
      async copy(id,i,size,path) {
        const etag = await verify(id,i,size);
        const dest = {...location,Key:key(path)};
        const metadata = await storage.getUploadMetadata(path);
        if (!metadata.cosFileId) throw new Error('metadata');
        const fingerprint = id+'-'+i;
        try {
          await call('sliceCopyFile',{...dest,CopySource:config.bucket+'.cos.'+config.region+'.myqcloud.com/'+source(id,i).Key,
            CopySliceSize:5*1024**3,Headers:{'x-cos-metadata-directive':'Replaced','x-cos-meta-fileid':metadata.cosFileId,
              'x-cos-meta-imc-source':fingerprint,'x-cos-forbid-overwrite':'true','x-cos-copy-source-if-match':etag}});
        } catch (error) { if (error.code!=='FileAlreadyExists') throw error; }
        const {headers} = await call('headObject',dest);
        if (Number(headers['content-length'])!==size || headers['x-cos-meta-imc-source']!==fingerprint) throw new Error('copy');
        return 'cloud://'+envId+'.'+config.bucket+'/'+path;
      },
      async remove(id,count) {
        if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('key');
        if (!count) return;
        const result = await call('deleteMultipleObject',{...location,Objects:Array.from({length:count},(_,i)=>({Key:source(id,i).Key}))});
        if (result.Error?.length) throw new Error('cleanup');
      }
    };
  }
  return Object.fromEntries(['verify','sign','chunk','copy','remove'].map(method=>[method,async (...args)=>(await (ready ||= connect()))[method](...args)]));
};
