export const megabytes = bytes => (bytes / 1000000).toFixed(1);
export function bufferLimit(value) {
 const mb=Number(value);if(!Number.isFinite(mb)||mb<10||mb>500)throw Error('Choose a buffer limit from 10 to 500 MB.');return mb*1000000;
}
export async function estimateDownload(sequence,store,signal){
 const frames=sequence.frames;
 const known=frames.map(f=>store.local.get(f.id)||store.entries.get(f.id));
 if(known.every(Boolean))return {bytes:known.reduce((n,e)=>n+e.blob.size,0),exact:true};
 const indexes=[...new Set([0,Math.floor((frames.length-1)/2),frames.length-1])];
 const samples=[];for(const i of indexes)samples.push(await store.get(frames[i],signal));
 signal.throwIfAborted();return {bytes:Math.ceil(samples.reduce((n,e)=>n+e.blob.size,0)/samples.length*frames.length),exact:indexes.length===frames.length};
}
