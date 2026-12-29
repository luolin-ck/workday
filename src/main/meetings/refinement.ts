import type {Utterance} from './align';

// Fun-ASR may emit /sil for background noise. Match whole control markers,
// including repetitions, without eating words or paths such as /silk or a/sil.
const silence=/(?<![\w./-])(?:\/sil)+(?![\w/-]|\.\w)|<sil>|\[sil\]/gi;

export function speechText(text:string){
  const cleaned=text.replace(silence,'');
  if(cleaned===text)return text;
  if(!/[\p{L}\p{N}]/u.test(cleaned))return '';
  return cleaned.trim().replace(/[ \t]{2,}/g,' ').replace(/ +([，。！？、,.!?])/g,'$1');
}

// Treat a product name as one word even if the streaming tokenizer split it.
// Keep the punctuation and spaces in the text, outside the comparison key.
function units(text:string){
  const matches=[...text.matchAll(/[a-zA-Z0-9]+|[\p{L}\p{N}]/gu)];
  return matches.map((match,i)=>({
    key:match[0].toLowerCase(),index:match.index!,
    text:text.slice(i===0?0:match.index,matches[i+1]?.index)
  }));
}

// The second pass has no word times. Match common words in order and distribute
// substitutions over the original speech windows, never over the trailing silence.
export function refineUtterance(draft:Utterance,refined:string|undefined,endMs:number):Utterance{
  const candidate=refined?.trim()??'';
  const clean=speechText(candidate);
  const fallback=speechText(draft.text);
  // An explicit silence result must clear the draft. An absent result retains it.
  if(candidate&&!clean)return {...draft,text:'',tokens:[],timestamps:[]};
  const text=clean&&!clean.includes('<|')&&clean.length<=Math.min(512,4*draft.text.length+16)&&/[\p{L}\p{N}]/u.test(clean)
    ?clean:fallback;
  const trimmedSilence=clean!==candidate||fallback!==draft.text;
  if(!trimmedSilence&&text===draft.text)return draft;
  const words=units(text);
  const unknown={...draft,text,tokens:[],timestamps:[]};
  if(!words.length)return unknown;
  // Preserve character indices into the original time array, including a
  // marker split over multiple tokenizer pieces.
  const raw=draft.tokens.join('').replaceAll('▁',' ').replace(silence,match=>' '.repeat(match.length));
  const original=units(raw);
  if(!original.length||original.length>256||words.length>256||draft.tokens.length!==draft.timestamps.length)return unknown;
  const times:number[]=[];
  for(const [i,token] of draft.tokens.entries()){
    const time=draft.timestamps[i];
    if(!Number.isFinite(time)||time<(draft.timestamps[i-1]??0)||Math.round((draft.start_time+time)*1000)>endMs)return unknown;
    for(let j=0;j<token.length;j++)times.push(time);
  }
  const n=original.length,m=words.length;
  const common=Array.from({length:n+1},()=>new Uint16Array(m+1));
  for(let i=n-1;i>=0;i--)for(let j=m-1;j>=0;j--){
    common[i][j]=original[i].key===words[j].key?1+common[i+1][j+1]:Math.max(common[i+1][j],common[i][j+1]);
  }
  const timestamps:number[]=[];
  let from=0;
  function fillUntil(i:number,j:number){
    const start=timestamps.length;
    // A missed phrase at an endpoint can span a speaker change. Keep the
    // sentence ending on its last anchor and use the remaining speech window
    // for the recovered phrase. The diarizer still has to confirm each label.
    if(i===n&&j===m&&j-start>=i-from+3&&from<i){
      const stop=words.findIndex((w,k)=>k>=start&&/[。！？!?]/u.test(w.text));
      const last=times[original[n-1].index];
      const available=endMs/1000-draft.start_time-last;
      if(stop>=start&&stop<j-1&&available>=(j-stop)*.1){
        const first=times[original[from].index];
        for(let k=start;k<stop;k++)timestamps.push(first+(last-first)*(k-start)/(stop-start));
        timestamps.push(last);
        const step=Math.min(.24,available/(j-stop));
        for(let k=stop+1;k<j;k++)timestamps.push(last+step*(k-stop));
        return;
      }
    }
    for(let k=start;k<j;k++){
      const index=from<i?from+Math.floor((k-start)*(i-from)/(j-start)):Math.max(0,from-1);
      timestamps.push(times[original[index].index]);
    }
  }
  for(let i=0,j=0;i<n&&j<m;){
    if(original[i].key===words[j].key){
      fillUntil(i,j);
      timestamps.push(times[original[i].index]);
      from=++i;
      j++;
    }else if(common[i+1][j]>=common[i][j+1])i++;
    else j++;
  }
  fillUntil(n,m);
  return {...draft,text,tokens:words.map(w=>w.text),timestamps,...(trimmedSilence?{trimmedSilence:true}:{})};
}
