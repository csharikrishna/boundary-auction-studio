/** FIFO with amortized O(1) removal and immediate release of consumed object references. */
export class AuditQueue<T> {
  private entries:Array<T|undefined>=[];
  private head=0;
  get length(){return this.entries.length-this.head;}
  push(value:T){this.entries.push(value);}
  peek():T|undefined{return this.entries[this.head];}
  shift():T|undefined{
    if(!this.length)return undefined;
    const value=this.entries[this.head];
    this.entries[this.head++]=undefined;
    if(this.head===this.entries.length){this.entries=[];this.head=0;}
    else if(this.head>=256&&this.head*2>=this.entries.length){this.entries=this.entries.slice(this.head);this.head=0;}
    return value;
  }
}
