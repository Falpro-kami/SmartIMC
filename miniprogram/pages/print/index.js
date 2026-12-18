const print = require('../../services/printer');
const monitor = require('../../services/printer-monitor');
const blank = {previewPage:1, previewSrc:'', previewError:'', enlarged:false, pageList:[]};
Page(require('../../utils/member-page')({
  data: {
    ...blank, device:null, file:null, pages:0, copies:1, sideIndex:0,
    sides:['单面','双面 · 长边','双面 · 短边'], progress:0, error:'', result:'', working:''
  },
  onShow() {
    this._visible = true;
    if (!this._monitor) this._monitor = monitor(this,print);
    this._monitor.show();
    if (this._job && !this.data.previewSrc && !this.data.previewError && !this._rendering)
      this.loadPreview(this.data.previewPage);
  },
  onHide() {
    this._visible = false;
    this._monitor?.hide();
  },
  onUnload() {
    this._closed = true;
    this._visible = false;
    this._monitor?.destroy();
    this.dropPreview();
    if (this._job && !this._sent) print.call('cancel',{job:this._job}).catch(()=>{});
  },
  async refresh() {
    if (this._manual) return;
    this._manual = true;
    try { await this._monitor?.refresh(); }
    finally { this._manual = false; }
  },
  dropPreview() {
    this._rendering = null;
    this._images = new Map();
  },
  async loadPreview(page) {
    const job = this._job;
    if (!this._visible || this._closed || !job || this._sent ||
        !Number.isInteger(page) || page < 1 || page > this.data.pages) return;
    const cached = this._images.get(page);
    const request = this._rendering = {};
    this.setData({previewPage:page,previewError:'',previewSrc:cached || ''});
    if (cached) { this._rendering = null; return; }
    try {
      const result = await print.call('preview',{job,page});
      if (this._rendering !== request || this._job !== job || this._closed || !this._visible) return;
      if (page !== result.page || !result.image) throw new Error('预览内容无效');
      const src = 'data:image/jpeg;base64,' + result.image;
      this._images.set(page,src);
      if (this._images.size > 3) this._images.delete(this._images.keys().next().value);
      this.setData({previewSrc:src});
    } catch (error) {
      if (this._rendering === request && this._visible && !this._closed)
        this.setData({previewError:error.message || '预览暂时不可用'});
    } finally {
      if (this._rendering === request) this._rendering = null;
    }
  },
  changePage(e) {
    if (this.data.working) return;
    const delta = e.currentTarget.dataset.delta;
    const next = delta ? this.data.previewPage+Number(delta) : Number(e.detail.value)+1;
    if (next !== this.data.previewPage) this.loadPreview(next);
  },
  previewFailed() {
    this._images?.delete(this.data.previewPage);
    this.setData({previewSrc:'',previewError:'预览显示失败'});
  },
  retryPreview() { this.loadPreview(this.data.previewPage); },
  enlarge() {
    if (!this.data.working && this.data.previewSrc) this.setData({enlarged:true});
  },
  closePreview() { this.setData({enlarged:false}); },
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
      this.dropPreview();
      this.setData({pages:result.pages,pageList:Array.from({length:result.pages},(_,i)=>'第 '+(i+1)+' 页')});
      this.loadPreview(1);
    } catch (error) {
      if (!this._closed) this.setData({file:null,pages:0,error:/cancel|取消/.test(error.errMsg || error.message)?'':error.message || '文件上传失败，请重试。'});
    } finally { if (!this._closed) this.setData({working:''}); }
  },
  clearFile() {
    if (this.data.working) return;
    if (this._job && !this._sent) print.call('cancel',{job:this._job}).catch(()=>{});
    this._job='';
    this.dropPreview();
    this.setData({...blank,file:null,pages:0,error:'',result:'',progress:0});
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
      if (!this._closed) this.setData({result:'已加入打印队列 · 任务 '+response.receipt});
    } catch (error) {
      if (!this._closed) this.setData({error:error.message || '操作未完成。'});
    } finally {
      if (!this._closed) {
        if (this._sent) {
          this._job='';
          this.dropPreview();
          this.setData({...blank,file:null,pages:0,progress:0,device:{...this.data.device,ready:false,label:'核对中',detail:'',tone:'busy'}});
        }
        this.setData({working:''});
        if (this._sent) this._monitor?.refresh(true);
      }
    }
  }
}));
