import {nativeImage} from 'electron';
import type {MeetingActive} from '../../shared/meeting-records';

export type RecordingMark = Exclude<MeetingActive['status'],'finishing'>;

// An 18 pt macOS template. The system supplies the foreground colour.
export function recordingIcon(status:RecordingMark){
  const size=36;
  const pixels=Buffer.alloc(size*size*4);
  // Vertical strokes with rounded ends, in points from the centre.
  const strokes = status==='recording' ? [[-6,0,1.5],[-3,0,4],[0,0,6],[3,0,3],[6,0,1.5]]
    : status==='paused' ? [[-2.5,0,5],[2.5,0,5]]
    : status==='interrupted' ? [[0,-2.5,3.5],[0,5,0]]
    : [[-5,0,0],[0,0,0],[5,0,0]];
  const radius=status==='recording'?1:1.5;
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const px=(x+.5)/2-9,py=(y+.5)/2-9;
    const distance=Math.min(...strokes.map(([cx,cy,half])=>Math.hypot(px-cx,Math.max(0,Math.abs(py-cy)-half))));
    pixels[(y*size+x)*4+3]=Math.round(255*Math.min(1,Math.max(0,(radius-distance)*2+.5)));
  }
  const icon=nativeImage.createFromBitmap(pixels,{width:size,height:size,scaleFactor:2});
  icon.setTemplateImage(true);
  return icon;
}
