const print = require('../../services/printer');
const clock = () => new Date().toTimeString().slice(0,8);
Page(require('../../utils/member-page')({
  data: {
    device:null, stamp:'', file:null, pages:0, copies:1, sideIndex:0,
    sides:['单面','双面 · 长边','双面 · 短边'], progress:0, error:'', result:'', checking:false, working:''
  },
  onShow() { this._visible=true; this.refresh(); },
  onHide() { this._visible=false; clearTimeout(this._timer); },
  onUnload() {
    this._closed=true;
    clearTimeout(this._timer);
    if (this._job && !this._sent) print.call('cancel',{job:this._job}).catch(()=>{});
  },
  async refresh() {
    if (!this._visible || this.data.checking) return;
    clearTimeout(this._timer);
    this.setData({checking:true});
    try {
      const {device} = await print.call('status');
      if (!this._closed) this.setData({device:print.describe(device),stamp:clock()});
    } catch (error) {
      if (!this._closed) this.setData({device:{offline:true,label:'未连接',tone:'warning',detail:error.message || '网络异常，请刷新'},stamp:clock()});
    } finally {
      if (!this._closed) this.setData({checking:false});
      if (this._visible && !this._closed) this._timer=setTimeout(()=>this.refresh(),this.data.device.ready?20000:10000);
    }
  },
  async choosePrint() {
    if (this.data.working || !this.data.device?.ready || this.data.file) return;
    this.setData({working:'选择文件',progress:0,error:'',result:'',transferred:''});
    try {
      const file = await print.pick();
      if (!file || this._closed) return;
      this.setData({file:{name:file.name,sizeLabel:file.sizeLabel},working:'正在上传'});
      const began = Date.now();
      const result = await print.upload(file,(progress,bytes)=>{
        const speed = Math.round(bytes/1024*1000/Math.max(1,Date.now()-began));
        const transferred = speed>=1024 ? (speed/1024).toFixed(1)+' MB/s' : speed+' KB/s';
        if (!this._closed) this.setData({progress,transferred,working:progress===100?'正在核对页数':'正在上传'});
      },()=>!this._closed);
      this._job=result.job;
      this._sent=false;
      this.setData({pages:result.pages});
    } catch (error) {
      if (!this._closed) this.setData({file:null,pages:0,error:/cancel|取消/.test(error.errMsg || error.message)?'':error.message || '文件上传失败，请重试。'});
    } finally { if (!this._closed) this.setData({working:''}); }
  },
  clearFile() {
    if (this.data.working) return;
    if (this._job && !this._sent) print.call('cancel',{job:this._job}).catch(()=>{});
    this._job='';
    this.setData({file:null,pages:0,error:'',result:'',progress:0});
  },
  pickSides(e) { if (!this.data.working) this.setData({sideIndex:Number(e.currentTarget.dataset.index)}); },
  adjust(e) {
    if (!this.data.working) this.setData({copies:Math.min(10,Math.max(1,this.data.copies+Number(e.currentTarget.dataset.delta)))});
  },
  async confirmPrint() {
    const {device,file,working,pages,sideIndex,sides,copies} = this.data;
    if (!this._job || working || !device?.ready || !pages || this._sent) return;
    this.setData({working:'等待确认',error:''});
    const job = this._job;
    try {
      const {confirm} = await wx.showModal({title:'确认打印',confirmText:'打印',
        content:file.name+'\n'+pages+' 页 · '+copies+' 份 · '+sides[sideIndex]+'\nA4 黑白，预计用纸 '+(sideIndex?Math.ceil(pages/2):pages)*copies+' 张\n发送至 HP Laser MFP 323sdn'});
      if (!confirm || !this._visible || this._closed) return;
      this._sent=true;
      this.setData({working:'正在提交'});
      let response;
      try { response=await print.call('submit',{job,sides:print.sides[sideIndex],copies,confirmed:true}); }
      catch (error) {
        const result=await print.call('result',{job}).catch(()=>null);
        if (result?.phase==='prepared' && error.message?.includes('不再空闲')) {
          this._sent=false;
          throw error;
        }
        if (result?.phase!=='accepted') throw new Error(error.message?.includes('失效')?error.message:'未确认是否入队，请先检查设备，避免重复打印。');
        response=result;
      }
      if (!this._closed) this.setData({result:'已加入打印队列 · 任务 '+response.receipt+'，请到设备旁确认出纸。'});
    } catch (error) {
      if (!this._closed) this.setData({error:error.message || '操作未完成。'});
    } finally {
      if (!this._closed) {
        if (this._sent) {
          this._job='';
          this.setData({file:null,pages:0,progress:0,device:{...this.data.device,ready:false,label:'核对中',detail:'正在更新队列',tone:'busy'}});
        }
        this.setData({working:''});
        this.refresh();
      }
    }
  }
}));
