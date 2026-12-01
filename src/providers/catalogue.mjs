import { products as jmaProducts, getProduct as getJma, discoverJma } from './jma.mjs';
import { utc } from '../core/metadata.mjs';
const noaa='https://cdn.star.nesdis.noaa.gov/GOES19/ABI/FD/GEOCOLOR/';
const eumet='https://view.eumetsat.int/geoserver/';
export const products=[...jmaProducts,
 {id:'noaa.goes19.full-disc.geocolor',satelliteId:'goes19',satellite:'GOES-19',name:'GeoColor',band:'geocolor',expectedIntervalMs:600000,coverage:{sourceWidth:678,sourceHeight:678},sourceUrl:noaa,description:'Daytime colour and nighttime composite. Nighttime city lights are a static background.',timeMeaning:'NOAA filename UTC slot; scan start/end not independently verified.',timeLabel:'Provider slot',creditLine:'NOAA / NESDIS / STAR | CIRA',rights:{minimumCredit:'NOAA / NESDIS / STAR | CIRA',acknowledgement:'Imagery: NOAA / NESDIS Center for Satellite Applications and Research; CIRA. Scaled and animated from GeoColor.'}},
 {id:'eumetsat.meteosat9.full-disc.natural',satelliteId:'meteosat9',satellite:'Meteosat-9',name:'Natural Colour RGB',band:'natural',expectedIntervalMs:900000,coverage:{sourceWidth:550,sourceHeight:550,projection:'AUTO:97004,9001,45.5,0',bounds:[-5600000,-5600000,5600000,5600000]},sourceUrl:'https://view.eumetsat.int/',description:'Indian Ocean view at 45.5°E. Natural Colour is a spectral composite.',timeMeaning:'EUMETView enumerated UTC product time; pixels are not independently timestamp-verified.',timeLabel:'Product time',creditLine:'EUMETSAT Meteosat RGB',rights:{minimumCredit:'EUMETSAT',acknowledgement:'Contains modified EUMETSAT Meteosat product ' + new Date().getUTCFullYear()}}];
const goesBase='https://cdn.star.nesdis.noaa.gov/GOES19/ABI/FD/';
const bands=['Blue visible','Red visible','Vegetation near IR','Cirrus near IR','Snow / ice near IR','Cloud particle size near IR','Shortwave IR','Upper-level water vapour','Mid-level water vapour','Lower-level water vapour','Cloud-top phase IR','Ozone IR','Clean longwave IR','Longwave IR','Dirty longwave IR','CO₂ longwave IR'];
const noaaModes=bands.map((name,i)=>[String(i+1).padStart(2,'0'),`B${i+1} · ${name}`]).concat([['AirMass','Air mass RGB'],['Sandwich','Sandwich RGB'],['DayConvection','Day convection RGB'],['DayNightCloudMicroCombo','Day / night cloud microphysics RGB'],['Dust','Dust RGB'],['FireTemperature','Fire temperature RGB'],['DMW','Derived motion winds']]);
const eumetModes=[['ir108','Infrared · 10.8 µm'],['ir039','Shortwave infrared · 3.9 µm'],['wv062','Water vapour · 6.2 µm'],['vis006','Visible · 0.6 µm'],['rgb_airmass','Air mass RGB'],['rgb_ash','Volcanic ash RGB'],['rgb_convection','Convection RGB'],['rgb_dust','Dust RGB'],['rgb_eview','HRV RGB'],['rgb_fog','Fog / low clouds RGB'],['rgb_microphysics','Day microphysics RGB'],['rgb_naturalenhncd','Enhanced natural colour RGB'],['rgb_snow','Snow RGB'],['rgb_tropicalairmass','Tropical air mass RGB']];
for(const [mode,name] of noaaModes){const base=products.find(p=>p.satelliteId==='goes19');products.push({...base,id:'noaa.goes19.full-disc.'+mode.toLowerCase(),band:mode.toLowerCase(),name,noaaMode:mode,expectedIntervalMs:mode==='DMW'?3600000:600000,sourceUrl:goesBase+mode+'/',description:name+'. Provider-rendered imagery; colours are not calibrated measurements.',rights:{...base.rights,acknowledgement:'Imagery: NOAA / NESDIS Center for Satellite Applications and Research; CIRA. Scaled and animated from '+name+'.'}});}
for(const [mode,name] of eumetModes){const base=products.find(p=>p.satelliteId==='meteosat9');products.push({...base,id:'eumetsat.meteosat9.full-disc.'+mode,band:mode,name,eumetLayer:'msg_iodc:'+mode,creditLine:'EUMETSAT Meteosat',description:'Indian Ocean view at 45.5°E. '+name+'. Provider-rendered imagery; colours are not calibrated measurements.'});}
export const isJma=p=>p.id.startsWith('jma.');
export function getProduct(id){const p=products.find(p=>p.id===id);if(!p)throw Error('Unsupported satellite product.');return p;}
export function goesTime(name,mode='GEOCOLOR'){const m=/^(\d{4})(\d{3})(\d{2})(\d{2})_GOES19-ABI-FD-([A-Za-z0-9]+)-678x678\.jpg$/.exec(name);if(!m||m[5]!==mode)throw Error('Invalid NOAA filename.');const[,y,d,h,n]=m,t=new Date(Date.UTC(+y,0,+d,+h,+n));if(+d<1||+h>23||+n>59||t.getUTCFullYear()!==+y)throw Error('Invalid NOAA observation date.');return utc(t.toISOString());}
export async function discover({product,signal}){
 if(isJma(product))return discoverJma({product,signal});
 const discoveredAt=new Date().toISOString();
 const get=async url=>{const r=await fetch(url,{signal,mode:'cors',credentials:'omit',cache:'no-store'});if(!r.ok)throw Error(`Observation request failed: HTTP ${r.status}.`);return r.text();};
 let rows;
 if(product.satelliteId==='goes19'){
  const mode=product.noaaMode||'GEOCOLOR',directory=product.sourceUrl;
  const doc=new DOMParser().parseFromString(await get(directory),'text/html');
  const names=[...new Set([...doc.querySelectorAll('a[href]')].map(a=>a.getAttribute('href')).filter(n=>n===n.slice(0,11)+'_GOES19-ABI-FD-'+mode+'-678x678.jpg' && /^\d{11}_/.test(n) && !n.includes('/')))].sort().slice(-144);
  rows=names.map(name=>({time:goesTime(name,mode),url:directory+name}));
 }else{
  const xml=text=>{const d=new DOMParser().parseFromString(text,'text/xml');if(d.querySelector('parsererror'))throw Error('Invalid EUMETView catalogue.');return d;};
  const layerName=product.eumetLayer||'msg_iodc:rgb_natural';
  const cap=xml(await get(eumet+'ows?service=WMS&version=1.3.0&request=GetCapabilities'));
  const layer=[...cap.getElementsByTagName('Layer')].find(l=>l.querySelector('Name')?.textContent===layerName);
  const end=utc(layer?.querySelector('Dimension[name="time"]')?.getAttribute('default'));
  const url=new URL(eumet+'gwc/service/wmts');url.search=new URLSearchParams({SERVICE:'WMTS',VERSION:'1.0.0',REQUEST:'GetDomainValues',Layer:layerName,Domain:'time',Time:new Date(Date.parse(end)-86400000).toISOString()+'/'+end,Limit:'144'});
  const domain=xml(await get(url)).getElementsByTagName('Domain')[0];if(!domain)throw Error('EUMETView returned no available times.');
  rows=[...new Set(domain.textContent.split(',').map(t=>utc(t.trim())))].sort().slice(-144).map(time=>{const u=new URL(eumet+'ows');u.search=new URLSearchParams({service:'WMS',version:'1.3.0',request:'GetMap',layers:layerName,styles:'',format:'image/jpeg',width:'550',height:'550',crs:product.coverage.projection,bbox:product.coverage.bounds.join(','),time,transparent:'false',bgcolor:'0x000000'});return{time,url:u.href};});
 }
 if(!rows.length)throw Error('No observations available.');
 return rows.map(({time,url})=>({id:product.id+'/'+time,productId:product.id,observedAt:time,discoveredAt,timeAuthority:'provider-time',source:{url,slot:time,locatorKind:'dated'}}));
}
