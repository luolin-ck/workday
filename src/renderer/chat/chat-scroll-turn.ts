// The collection tracks inserted/removed turns; their layout can change after images load.
export function createChatTurnLookup(container:HTMLElement) {
  const turns=container.getElementsByClassName('message user') as HTMLCollectionOf<HTMLElement>;
  let active=0;
  return () => {
    if(!turns.length)return null;
    const top=container.getBoundingClientRect().top+32;
    const startsAbove=(index:number)=>turns[index].getBoundingClientRect().top<=top;
    if(active>=turns.length || (active>0 && !startsAbove(active)) || (active+1<turns.length && startsAbove(active+1))) {
      let left=0,right=turns.length;
      while(left<right){
        const middle=Math.floor((left+right)/2);
        if(startsAbove(middle))left=middle+1;
        else right=middle;
      }
      active=Math.max(0,left-1);
    }
    return turns[active].dataset.messageId??null;
  };
}
