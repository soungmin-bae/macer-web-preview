/* Optional read-only Alexandria website API route. The hosting origin must run
 * the fixed-path gateway; GitHub Pages alone cannot serve these requests. */
(function(root){
'use strict';
const S=()=>root.StructureSearch;
const idPattern=/^agm[0-9]{9}$/;
const base=()=>{
  const value=root.MacerAlexandriaGatewayBase||root.document?.querySelector('meta[name="macer-alexandria-gateway"]')?.content;
  if(typeof value!=='string'||!value)return null;
  const url=new URL(value,root.location?.href||'https://localhost/');
  if(url.protocol!=='https:'&&url.hostname!=='127.0.0.1'&&url.hostname!=='localhost')throw Error('Alexandria gateway must use HTTPS.');
  if(url.username||url.password||url.search||url.hash)throw Error('Invalid Alexandria gateway address.');
  return url.href.replace(/\/$/,'');
};
const api=(kind,id,params)=>{
  const rootUrl=base();if(!rootUrl)throw Error('Alexandria gateway is not configured.');
  const url=new URL(rootUrl+'/alexandria/'+kind+(id?'/'+id:''));
  for(const [key,value] of Object.entries(params||{}))if(value!==null&&value!==undefined)url.searchParams.set(key,value);
  return url.href;
};
function chemistry(query,mode){
  if(mode==='id')return null;
  if(mode==='formula'){S().formula(query);return query.trim().replace(/[₀-₉]/g,c=>String('₀₁₂₃₄₅₆₇₈₉'.indexOf(c)));}
  const elements=Object.keys(S().formula(query.replace(/[\s,]+/g,'')));
  return (mode==='only'?'=':'')+elements.join(' ');
}
function summary(row){
  if(!row||!idPattern.test(row.mat_id)||typeof row.formula!=='string'||!Number.isSafeInteger(row.nsites)||row.nsites<1||row.nsites>512||!Number.isInteger(row.spg)||row.spg<1||row.spg>230)throw Error('Alexandria gateway returned an invalid structure summary.');
  const elements=Object.keys(S().formula(row.formula));
  return {id:row.mat_id,chemical_formula_reduced:row.formula,elements,nsites:row.nsites,_alexandria_space_group:row.spg,_alexandria_hull_distance:Number.isFinite(row.e_above_hull)?row.e_above_hull:null};
}
function matches(item,query,mode){
  if(mode==='id')return item.id===query.trim();
  const actual=S().formula(item.chemical_formula_reduced);
  if(mode==='formula')return JSON.stringify(actual)===JSON.stringify(S().formula(query));
  const wanted=Object.keys(S().formula(query.replace(/[\s,]+/g,'')));
  return wanted.every(e=>Object.hasOwn(actual,e))&&(mode!=='only'||wanted.length===Object.keys(actual).length);
}
async function search(query,mode='formula',cursor=null,signal){
  let json,decodedBytes;
  if(mode==='id'){
    const id=query.trim();if(!idPattern.test(id))throw Error('Enter an Alexandria ID such as agm003201810.');
    ({json,decodedBytes}=await S().bounded(api('structure',id),65536,signal));
    const item=summary({mat_id:json.mat_id,formula:json.formula,nsites:json.nsites_shown,spg:json.spg,e_above_hull:json.e_above_hull});
    return {items:[item],next:null,decodedBytes};
  }
  const params={chemistry:chemistry(query,mode),after:cursor};
  ({json,decodedBytes}=await S().bounded(api('search',null,params),1048576,signal));
  if(!Array.isArray(json.results)||json.results.length>100||!(json.next_cursor===null||typeof json.next_cursor==='string'))throw Error('Alexandria gateway returned an invalid search page.');
  // The website API repeats the cursor row at the start of the next page.
  const cursorId=cursor?.match(/,(agm[0-9]{9})$/)?.[1];
  const items=json.results.map(summary).filter(item=>item.id!==cursorId&&matches(item,query,mode));
  items.sort((a,b)=>(a._alexandria_hull_distance??Infinity)-(b._alexandria_hull_distance??Infinity)||a.id.localeCompare(b.id));
  if(json.next_cursor&&(!/^[A-Za-z0-9.,_-]{1,100}$/.test(json.next_cursor)||json.next_cursor===cursor))throw Error('Alexandria gateway returned an invalid next page.');
  return {items,next:json.next_cursor,decodedBytes};
}
function structure(json){
  const cell=json?.lattice?.matrix,sites=json?.sites;
  if(json?.['@class']!=='Structure'||!Array.isArray(cell)||cell.length!==3||cell.some(row=>!Array.isArray(row)||row.length!==3||row.some(x=>!Number.isFinite(x)))||!Array.isArray(sites)||!sites.length||sites.length>512)throw Error('Alexandria gateway returned an invalid structure.');
  if(!Number.isFinite(root.Structures.determinant(cell))||Math.abs(root.Structures.determinant(cell))<1e-10||JSON.stringify(json.lattice.pbc)!=='[true,true,true]')throw Error('Alexandria structure has an invalid periodic lattice.');
  const atoms=sites.map(site=>{
    const species=site?.species,xyz=site?.xyz;
    if(!Array.isArray(species)||species.length!==1||species[0]?.occu!==1||!root.Structures.atomicNumber(species[0]?.element)||!Array.isArray(xyz)||xyz.length!==3||xyz.some(x=>!Number.isFinite(x)))throw Error('Alexandria structure has unsupported occupancy or coordinates.');
    return {element:species[0].element,position:xyz.slice(),mask:[true,true,true]};
  });
  return {cell:cell.map(row=>row.slice()),pbc:[true,true,true],atoms,comment:'Alexandria PBE',format:'poscar'};
}
async function getStructure(id,signal){
  if(!idPattern.test(id))throw Error('Invalid Alexandria ID.');
  const [{json:record,decodedBytes},{json:detail}]=await Promise.all([
    S().bounded(api('download',id),524288,signal),S().bounded(api('structure',id),65536,signal)
  ]);
  if(detail.mat_id!==id||detail.nsites_shown!==record?.sites?.length)throw Error('Alexandria detail and structure do not match.');
  const parsed=structure(record);parsed.comment='Alexandria PBE '+id;
  const counts={};for(const atom of parsed.atoms)counts[atom.element]=(counts[atom.element]||0)+1;
  const composition=S().formula(Object.entries(counts).sort(([a],[b])=>a.localeCompare(b)).map(([e,n])=>e+n).join(''));
  if(JSON.stringify(composition)!==JSON.stringify(S().formula(detail.formula)))throw Error('Alexandria structure composition does not match its summary.');
  const encoded=new TextEncoder().encode(JSON.stringify({cell:parsed.cell,atoms:parsed.atoms.map(a=>[a.element,a.position])}));
  const hash=await root.crypto.subtle.digest('SHA-256',encoded);
  const originalStructureHash=Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('');
  return {structure:parsed,decodedBytes,provenance:{provider:'Alexandria',dataset:'PBE',id,url:'https://alexandria.icams.rub.de/structure.html?mat_id='+id,license:'CC-BY-4.0',licenseUrl:'https://creativecommons.org/licenses/by/4.0/',attribution:'Alexandria Materials Database',providerTerms:'https://alexandria.icams.rub.de/about.html',originalStructureHash,modified:false,databaseSpaceGroup:detail.spg}};
}
root.StructureSearchGateway=Object.freeze({enabled:()=>!!base(),search,getStructure,summary,structure});
if(typeof module==='object'&&module.exports)module.exports=root.StructureSearchGateway;
})(globalThis);
