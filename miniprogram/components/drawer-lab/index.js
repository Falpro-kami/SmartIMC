const access = require('../../services/access');

Component({
  data: { scene:'day', date:'', figures:[], counts:null, unset:0, selectedId:'', error:false },
  lifetimes: {
    attached() {
      this.setClock();
      this._unsubscribe = access.subscribeChanges('members', () => this.refresh());
      this.refresh();
    },
    detached() {
      this._epoch++;
      clearTimeout(this._clock);
      this._unsubscribe?.();
    }
  },
  methods: {
    setClock() {
      const now = new Date();
      const hour = now.getHours();
      const next = new Date(now);
      next.setHours(hour < 6 ? 6 : hour < 18 ? 18 : 24, 0, 0, 0);
      this.setData({scene:hour >= 6 && hour < 18 ? 'day' : 'night',
        date:(now.getMonth()+1) + '月' + now.getDate() + '日'});
      this._clock = setTimeout(() => this.setClock(), next.getTime() - now.getTime());
    },
    async refresh() {
      const epoch = this._epoch = (this._epoch || 0) + 1;
      const statuses = new Map();
      let offset = 0;
      try {
        for (;;) {
          const page = await access.directory(offset);
          if (epoch !== this._epoch) return;
          for (const {id, name, presence} of page.members) statuses.set(id, {id, name, presence});
          if (!page.hasMore) break;
          if (!Number.isInteger(page.nextOffset) || page.nextOffset <= offset) throw new Error('Invalid directory page');
          offset = page.nextOffset;
        }
        const groups = new Map(['在位','出差','下班'].map(label => [label,{label,count:0,names:[]}]));
        const figures = [];
        let unset = 0;
        for (const {id, name, presence} of statuses.values()) {
          const group = groups.get(presence);
          if (!group) { unset++; continue; }
          group.count++;
          if (group.names.length < 3) group.names.push(name || '成员');
          if (presence === '在位' && figures.length < 4) figures.push({id, name});
        }
        const selectedId = figures.some(person => person.id === this.data.selectedId) ? this.data.selectedId : '';
        const counts = Array.from(groups.values(), ({label,count,names}) => ({
          label, count, preview:names.join('、') + (count > names.length ? ' 等' + count + '人' : '')
        }));
        this.setData({figures, counts, unset, selectedId, error:false});
      } catch (_) {
        if (epoch === this._epoch) this.setData({figures:[], counts:null, selectedId:'', unset:0, error:true});
      }
    },
    openDirectory() { this.triggerEvent('directory'); },
    pickPerson(event) {
      const id = event.currentTarget.dataset.id;
      this.setData({selectedId:this.data.selectedId === id ? '' : id});
    }
  }
});
