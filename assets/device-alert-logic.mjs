export const ALERT_SECONDS = 2;
export class FatigueAlert {
  reset(){this.level='Unknown';this.since=null;this.last=null;this.lastSeen=null;this.active=false;}
  constructor(){this.reset();}
  observe(level,captured,completed){
    if (!Number.isFinite(captured)||!Number.isFinite(completed)||completed<captured||completed-captured>1000||(this.last!==null&&captured<=this.last)){
      const last=this.last; this.reset();this.last=last;return null;
    }
    if (!['Mild','Severe'].includes(level)||level!==this.level||this.last===null||captured-this.last>500){
      this.since=['Mild','Severe'].includes(level)?captured:null;
      this.active=false;
    }
    this.level=level;this.last=captured;this.lastSeen=captured;
    this.active=this.since!==null&&captured-this.since>=ALERT_SECONDS*1000;
    return this.active?level:null;
  }
}
