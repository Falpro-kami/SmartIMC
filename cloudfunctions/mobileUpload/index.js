const cloud = require('wx-server-sdk');
const access = require('./access');
cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
const db = cloud.database({throwOnNotFound:false});
const html = require('node:fs').readFileSync(__dirname+'/upload.html','utf8');
const headers = {'cache-control':'no-store','referrer-policy':'no-referrer','X-Content-Type-Options':'nosniff',
  'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self' https://*.cos.ap-shanghai.myqcloud.com; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"};
const response = value => ({statusCode:200,headers:{...headers,'content-type':'application/json; charset=utf-8'},body:JSON.stringify(value)});
exports.main = async (event={}) => {
  const http = !!event.httpMethod;
  try {
    const app = require('./service').service(db,access,require('./storage')('well-leopon-d5glrufc6e4fd4413'));
    if (http) {
      if (event.httpMethod==='GET') return {statusCode:200,headers:{...headers,'content-type':'text/html; charset=utf-8'},body:html};
      if (event.httpMethod!=='POST' || typeof event.body!=='string' || event.body.length>64000) return response({ok:false});
      const input = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body,'base64').toString() : event.body);
      return response({ok:true,...await app.run(null,input,true)});
    }
    const context = cloud.getWXContext();
    if (!context.OPENID && event.Type==='Timer' && event.TriggerName==='imc-upload-cleanup') return app.clean();
    if (!context.OPENID && event.action==='printerCheck') return await require('./printer').check(event);
    const id = access.identity(context);
    if (!id) return {ok:false,message:'请从小程序选择手机文件。'};
    return {ok:true,...await app.run(id,event)};
  } catch(error) {
    if (!error.safe) console.error('mobileUpload',error.code || error.name, error.statusCode || '',error.stack?.split('\n')[1]?.trim());
    const result = {ok:false,message:error.safe ? error.message : '文件传输未完成，请检查网络后重试。'};
    return http ? response(result) : result;
  }
};
