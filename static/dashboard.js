const $ = id => document.getElementById(id);
const fmt = (n, suffix='') => n == null ? '—' : n + suffix;
const date = s => s == null ? '—' : new Date(s*1000).toLocaleString();
const labels = {cpu:'CPU', memory:'Memory', disk:'Disk'};
const keys = ['cpu','memory','disk'];
let metricHistory=[], processCache=[], incidentCache=[], thresholdsLoaded=false;
let selectedRange=10, visibleSeries=new Set(['cpu','memory']), selectedTimestamp=null;
let paused=false, chartSamples=[], chartGeometry=null, hoverIndex=null;
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function setTheme(theme){
  document.documentElement.dataset.theme=theme;
  $('theme-label').textContent=theme==='dark'?'Light':'Dark';
  $('theme-toggle').setAttribute('aria-label',theme==='dark'?'Switch to light theme':'Switch to dark theme');
  try{localStorage.setItem('pulseops-theme',theme);}catch(_){}
  drawChart();
}
let savedTheme='light';
try{savedTheme=localStorage.getItem('pulseops-theme')||'light';}catch(_){}
$('theme-toggle').addEventListener('click',()=>setTheme(document.documentElement.dataset.theme==='dark'?'light':'dark'));

function blankRow(body,columns,message){
  const cell=body.insertRow().insertCell();cell.colSpan=columns;cell.textContent=message;
}
function renderProcesses(){
  const field=$('process-sort').value, query=$('process-search').value.trim().toLowerCase(), limit=$('process-limit').value;
  const body=$('processes');body.replaceChildren();
  const matches=processCache.filter(p=>p.name.toLowerCase().includes(query)||String(p.pid).includes(query));
  matches.sort((a,b)=>field==='name'?a.name.localeCompare(b.name):(b[field]??-1)-(a[field]??-1));
  const display=limit==='all'?matches:matches.slice(0,Number(limit));
  $('process-count').textContent=processCache.length?('Showing '+display.length+' of '+matches.length+' matching processes'):'Waiting for process readings';
  if(!display.length){blankRow(body,4,processCache.length?'No processes match your search.':'Waiting for measured process data.');return;}
  for(const p of display){
    const row=body.insertRow();
    [p.name,p.pid,fmt(p.cpu,'%'),fmt(p.rss_mb,' MiB')].forEach((v,i)=>{
      const cell=row.insertCell();cell.textContent=v;
      if(i===0){cell.className='process-name';cell.title=p.name;}
    });
  }
}
function renderIncidents(){
  const body=$('events');body.replaceChildren();
  const status=$('incident-status').value, metric=$('incident-metric').value;
  const matches=incidentCache.filter(x=>(metric==='all'||x.metric===metric)&&(status==='all'||(status==='open'?x.resolved==null:x.resolved!=null)));
  if(!matches.length){blankRow(body,5,incidentCache.length?'No incidents match these filters.':'No threshold incidents recorded yet.');return;}
  matches.forEach(x=>{
    const row=body.insertRow();
    [labels[x.metric]||x.metric, x.resolved==null?'Open':'Resolved',fmt(x.peak,'%'),date(x.started),date(x.resolved)].forEach((v,i)=>{
      const td=row.insertCell();td.textContent=v;
      if(i===1)td.className='status'+(x.resolved==null?' open':'');
    });
  });
}
function showSettings(values){
  keys.forEach(key=>{$('setting-'+key).value=values[key];});
  thresholdsLoaded=true;
}
function renderTips(data,s,stale){
  const box=$('tips');box.replaceChildren();
  const messages=[];
  if(stale)messages.push('Readings are delayed. Check the monitoring terminal.');
  else{
    if(s.memory>=data.thresholds.memory)messages.push('Memory usage is elevated. Sort the process explorer by memory and close unused applications normally.');
    if(s.cpu>=data.thresholds.cpu)messages.push('CPU usage is elevated. Sort the process explorer by CPU to identify demanding applications.');
    if(s.disk>=data.thresholds.disk)messages.push('Disk usage is elevated. Review large files and free up space safely.');
    if(s.battery!=null&&s.battery<=20&&!s.charging)messages.push('Battery charge is low. Connect a charger when convenient.');
    if(!messages.length)messages.push('All monitored resources are below your chosen alert thresholds.');
  }
  for(const message of messages){const item=document.createElement('li');item.textContent=message;box.appendChild(item);}
}
function setMetric(name,value,threshold=100){
  $(name).textContent=fmt(value,'%');
  $(name+'-bar').style.width=(value==null?0:Math.min(100,Math.max(0,value)))+'%';
  $(name+'-bar').classList.toggle('high',value!=null&&value>=threshold);
}

function sampleIndex(){
  if(!chartSamples.length)return null;
  if(selectedTimestamp===null)return chartSamples.length-1;
  let index=0;
  chartSamples.forEach((s,i)=>{if(Math.abs(s.timestamp-selectedTimestamp)<Math.abs(chartSamples[index].timestamp-selectedTimestamp))index=i;});
  return index;
}
function showSample(i){
  const slider=$('sample-slider'), sample=chartSamples[i];
  slider.disabled=!chartSamples.length;slider.max=Math.max(0,chartSamples.length-1);
  if(!sample){$('sample-detail').textContent='Waiting for data.';return;}
  slider.value=i;
  $('sample-detail').textContent=new Date(sample.timestamp*1000).toLocaleTimeString()+' · '+keys.filter(k=>visibleSeries.has(k)).map(k=>labels[k]+' '+fmt(sample[k],'%')).join(' · ');
}
function drawChart(){
  const canvas=$('trend'),rect=canvas.getBoundingClientRect(),dpr=window.devicePixelRatio||1;
  if(rect.width===0||rect.height===0)return;
  canvas.width=Math.round(rect.width*dpr);canvas.height=Math.round(rect.height*dpr);
  const ctx=canvas.getContext('2d');ctx.scale(dpr,dpr);
  const left=41,right=rect.width-15,top=15,bottom=rect.height-27;
  const latest=metricHistory.at(-1)?.timestamp;
  const start=latest==null?0:latest-selectedRange*60;
  chartSamples=metricHistory.filter(s=>s.timestamp>=start);
  chartGeometry={left,right,start,end:latest??start};
  $('chart-subtitle').textContent='Last '+selectedRange+' min · '+chartSamples.length+' sample'+(chartSamples.length===1?'':'s');
  const x=t=>left+(right-left)*Math.max(0,Math.min(1,(t-start)/(selectedRange*60)));
  const y=v=>bottom-(bottom-top)*v/100;
  ctx.font='11px "Segoe UI", sans-serif';ctx.textAlign='right';ctx.fillStyle=css('--muted');
  ctx.lineWidth=1;
  for(let v=0;v<=100;v+=25){
    ctx.strokeStyle=css('--line');ctx.beginPath();ctx.moveTo(left,y(v));ctx.lineTo(right,y(v));ctx.stroke();ctx.fillText(v+'%',left-7,y(v)+4);
  }
  if(!chartSamples.length){ctx.textAlign='center';ctx.fillText('Waiting for samples',rect.width/2,rect.height/2);showSample(null);return;}
  const colors={cpu:css('--purple'),memory:css('--green'),disk:css('--blue')};
  for(const key of visibleSeries){
    ctx.strokeStyle=colors[key];ctx.fillStyle=colors[key];ctx.lineWidth=2.1;ctx.beginPath();
    chartSamples.forEach((s,i)=>{if(i===0||s.timestamp-chartSamples[i-1].timestamp>15)ctx.moveTo(x(s.timestamp),y(s[key]));else ctx.lineTo(x(s.timestamp),y(s[key]));});
    ctx.stroke();
    if(chartSamples.length===1){const s=chartSamples[0];ctx.beginPath();ctx.arc(x(s.timestamp),y(s[key]),3,0,2*Math.PI);ctx.fill();}
  }
  ctx.font='11px "Segoe UI", sans-serif';ctx.fillStyle=css('--muted');ctx.textAlign='left';
  ctx.fillText(new Date(start*1000).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}),left,rect.height-8);
  ctx.textAlign='right';ctx.fillText('Latest',right,rect.height-8);
  const index=hoverIndex==null?sampleIndex():Math.min(hoverIndex,chartSamples.length-1);
  const selected=chartSamples[index];
  if(selected){
    const sx=x(selected.timestamp);
    ctx.strokeStyle=css('--muted');ctx.lineWidth=1;ctx.setLineDash([3,4]);ctx.beginPath();ctx.moveTo(sx,top);ctx.lineTo(sx,bottom);ctx.stroke();ctx.setLineDash([]);
    for(const key of visibleSeries){ctx.fillStyle=colors[key];ctx.beginPath();ctx.arc(sx,y(selected[key]),3.3,0,2*Math.PI);ctx.fill();}
  }
  showSample(index);
}
function closestSample(clientX){
  if(!chartGeometry||!chartSamples.length)return null;
  const rect=$('trend').getBoundingClientRect(),g=chartGeometry;
  const t=g.start+Math.max(0,Math.min(1,(clientX-rect.left-g.left)/(g.right-g.left)))*selectedRange*60;
  let nearest=0;
  chartSamples.forEach((s,i)=>{if(Math.abs(s.timestamp-t)<Math.abs(chartSamples[nearest].timestamp-t))nearest=i;});
  return nearest;
}
$('trend').addEventListener('pointermove',e=>{
  const i=closestSample(e.clientX);if(i===null)return;
  hoverIndex=i;drawChart();
  const s=chartSamples[i],tooltip=$('chart-tooltip'),rect=$('trend').getBoundingClientRect();
  tooltip.textContent=new Date(s.timestamp*1000).toLocaleTimeString()+'\n'+[...visibleSeries].map(k=>labels[k]+': '+fmt(s[k],'%')).join('\n');
  tooltip.hidden=false;tooltip.style.left=Math.max(0,Math.min(rect.width-tooltip.offsetWidth,e.clientX-rect.left+12))+'px';
});
$('trend').addEventListener('pointerleave',()=>{hoverIndex=null;$('chart-tooltip').hidden=true;drawChart();});
$('trend').addEventListener('click',e=>{const i=closestSample(e.clientX);if(i!==null){selectedTimestamp=chartSamples[i].timestamp;hoverIndex=null;drawChart();}});
$('sample-slider').addEventListener('input',e=>{hoverIndex=null;selectedTimestamp=chartSamples[Number(e.target.value)]?.timestamp??null;drawChart();});
document.querySelectorAll('[data-range]').forEach(btn=>btn.addEventListener('click',()=>{
  selectedRange=Number(btn.dataset.range);selectedTimestamp=null;hoverIndex=null;
  document.querySelectorAll('[data-range]').forEach(b=>b.setAttribute('aria-pressed',String(b===btn)));drawChart();
}));
document.querySelectorAll('[data-series]').forEach(btn=>btn.addEventListener('click',()=>{
  const key=btn.dataset.series;
  if(visibleSeries.has(key)){if(visibleSeries.size===1)return;visibleSeries.delete(key);}else visibleSeries.add(key);
  btn.setAttribute('aria-pressed',String(visibleSeries.has(key)));drawChart();
}));

function render(data){
  const s=data.latest;$('device').textContent=data.device+' · '+data.platform;
  if(!thresholdsLoaded)showSettings(data.thresholds);
  if(!s)return;
  const stale=Date.now()/1000-s.timestamp>16;
  $('connection').innerHTML=stale?'<i></i> Sample delayed':'<i></i> Live';
  $('connection').classList.toggle('offline',stale);$('connection').classList.remove('paused');
  $('updated').textContent='Last sample: '+date(s.timestamp);
  keys.forEach(k=>setMetric(k,s[k],data.thresholds[k]));setMetric('battery',s.battery,101);
  $('cpu-detail').textContent='Alert threshold: '+data.thresholds.cpu+'%';
  $('memory-detail').textContent=s.memory_total+' GiB installed · alert at '+data.thresholds.memory+'%';
  $('disk-detail').textContent=s.disk_free+' GiB free · alert at '+data.thresholds.disk+'%';
  $('battery-detail').textContent=s.battery==null?'Not available on this device':s.charging?'Plugged in':'On battery power';
  $('download').textContent=fmt(s.download,' KiB/s');$('upload').textContent=fmt(s.upload,' KiB/s');
  $('uptime').textContent=Math.floor(s.uptime/86400)+'d '+Math.floor((s.uptime%86400)/3600)+'h '+Math.floor((s.uptime%3600)/60)+'m';
  $('notice').textContent=stale?'Monitoring samples are delayed. Check the terminal.':data.active.length?data.active.map(x=>(labels[x.metric]||x.metric)+' usage is elevated').join(' · '):'All monitored resource usages are below their alert thresholds.';
  $('notice').classList.toggle('warn',stale||data.active.length>0);
  $('score').textContent=data.headroom??'—';$('score-symbol').textContent=data.headroom==null?'—':data.headroom+'%';
  $('score-ring').style.background='conic-gradient(var(--purple) '+(data.headroom??0)+'%, var(--soft) '+(data.headroom??0)+'%)';
  renderTips(data,s,stale);
  processCache=data.processes||[];renderProcesses();
  incidentCache=data.incidents||[];$('active').textContent=data.active.length+' active';renderIncidents();
  metricHistory=data.history||[];drawChart();
}
let requestRunning=false;
async function refresh(){
  if(paused||requestRunning)return;
  requestRunning=true;
  try{
    const response=await fetch('/api/health',{cache:'no-store'});if(!response.ok)throw new Error();
    const data=await response.json();if(!paused)render(data);
  }catch(e){
    if(!paused){$('connection').innerHTML='<i></i> Disconnected';$('connection').classList.add('offline');$('notice').textContent='Cannot reach the local monitor. Check whether Python is still running.';$('notice').classList.add('warn');}
  }finally{requestRunning=false;}
}
$('pause').addEventListener('click',()=>{
  paused=!paused;$('pause').textContent=paused?'Resume live view':'Pause live view';$('pause').setAttribute('aria-pressed',String(paused));
  if(paused){
    $('connection').innerHTML='<i></i> View paused';$('connection').classList.remove('offline');$('connection').classList.add('paused');
    $('notice').textContent='Live view paused. Background monitoring and history collection continue.';$('notice').classList.remove('warn');
  }else{
    $('connection').classList.remove('paused');$('connection').innerHTML='<i></i> Connecting';refresh();
  }
});
['process-sort','process-limit'].forEach(id=>$(id).addEventListener('change',renderProcesses));
$('process-search').addEventListener('input',renderProcesses);
['incident-status','incident-metric'].forEach(id=>$(id).addEventListener('change',renderIncidents));
$('settings-form').addEventListener('submit',async e=>{
  e.preventDefault();const message=$('settings-message');
  const values=Object.fromEntries(keys.map(k=>[k,Number($('setting-'+k).value)]));
  try{
    const response=await fetch('/api/settings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(values)});
    const data=await response.json();if(!response.ok)throw new Error(data.error||'Could not save.');
    showSettings(data.thresholds);message.textContent='Saved. Alerts update on the next reading.';refresh();
  }catch(err){message.textContent=err.message;}
});
$('reset').addEventListener('click',()=>{showSettings({cpu:90,memory:85,disk:90});$('settings-message').textContent='Defaults selected. Click Save thresholds to apply.';});
window.addEventListener('resize',drawChart);
setTheme(savedTheme==='dark'?'dark':'light');refresh();setInterval(refresh,5000);
