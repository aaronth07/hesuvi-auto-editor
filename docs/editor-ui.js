'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const form=$('editor'), fileInput=$('recording'), output=$('output');
  let files=[],referenceFile=null,stimulusBuffer=null,assetLoading=true,assetRun=0,worker=null,run=0,urls=[],audio=null,report=null,results=[],running=false,pendingResolve=null,inspection=0;
  const routing={FL:[0,1],SL:[2,3],BL:[4,5],FC:[6,13],FR:[8,7],SR:[10,9],BR:[12,11]};
  const labels={FL:'Front left',SL:'Side left',BL:'Back left',FC:'Front center',FR:'Front right',SR:'Side right',BR:'Back right'};
  const available=location.protocol!=='file:'&&!!window.Worker&&!!window.crypto?.subtle;
  if(!available){$('environment-error').hidden=false;$('environment-error').textContent=location.protocol==='file:'?'Open this app with Launch.cmd, or use its HTTPS website. Direct file opening cannot start the processing worker.':'This browser needs Web Workers and a secure context. Use a current browser over HTTPS or localhost.';}
  function busy(value){running=value;$('process').disabled=value||!files.length||!available||assetLoading||!referenceFile||!stimulusBuffer;$('process').textContent=$('input-type').value==='edited'?(files.length>1?'Align HRIRs':'Align HRIR'):(files.length>1?'Process recordings':'Process recording');$('cancel').hidden=!value;for(const id of ['input-type','choose','reload-references','override','pre','tail','allow-missing-lfe','ignore-leading-audio','allow-truncation'])$(id).disabled=value; if(!value)updateOverride();form.setAttribute('aria-busy',String(value));}
  function clearResult(){inspection++;urls.forEach(URL.revokeObjectURL);urls=[];results=[];$('batch-results').hidden=true;$('batch-list').replaceChildren();audio=null;report=null;spectrumCache=null;output.hidden=true;$('output-heading').textContent='Output';for(const id of ['download-wav','download-prefix','download-report'])$(id).removeAttribute('href');$('plots').replaceChildren();$('channel-stats').replaceChildren();$('download-prefix').hidden=true;}
  function stop(){run++;worker?.terminate();worker=null;if(pendingResolve){pendingResolve({type:'canceled'});pendingResolve=null;}busy(false);}
  function invalidate(){stop();clearResult();$('status').textContent='';$('error').hidden=true;$('warning').hidden=true;$('continue-truncation').hidden=true;}
  function error(message){$('error').textContent=message;$('error').hidden=false;$('status').textContent='';}
  function choose(selection){$('allow-truncation').checked=false;invalidate();files=Array.from(selection);$('file-name').textContent=files.length===0?'Drop WAV files here':files.length===1?`${files[0].name} · ${(files[0].size/1048576).toFixed(2)} MiB`:`${files.length} WAV files selected`;busy(false);}
  $('choose').onclick=()=>fileInput.click();
  async function loadReferences(){
    invalidate();assetLoading=true;const id=++assetRun;busy(false);$('reference-name').textContent='Loading Apple reference and 7.1 Dirac stimulus…';
    try {
      const responses=await Promise.all(['assets/apple-reference.wav?v=41e220201015','assets/dirac-7.1.wav?v=e607d3fdc38e'].map(url=>fetch(url)));
      if(responses.some(response=>!response.ok))throw new Error('Reference download failed.');
      const [apple,dirac]=await Promise.all(responses.map(response=>response.arrayBuffer()));if(id!==assetRun)return;
      referenceFile=new File([apple],'apple-reference.wav',{type:'audio/wav'});stimulusBuffer=dirac;
      $('reference-name').textContent='Apple reference · 14 channels · 48 kHz. Base stimulus: 7.1 Dirac.';
    }catch{if(id!==assetRun)return;referenceFile=null;stimulusBuffer=null;$('reference-name').textContent='Reference files unavailable.';$('reference-section').open=true;error('The Apple reference or 7.1 Dirac stimulus could not be loaded. Select Reload reference files, or extract the complete standalone package.');}
    if(id===assetRun){assetLoading=false;busy(false);}
  }
  $('reload-references').onclick=loadReferences;
  $('continue-truncation').onclick=()=>{$('allow-truncation').checked=true;form.requestSubmit();};
  $('allow-truncation').onchange=invalidate;
  function updateMode(){const edited=$('input-type').value==='edited';$('advanced').hidden=false;$('capture-settings').hidden=edited;$('truncation-setting').hidden=!edited;$('recording-heading').textContent=edited?'Edited HRIR':'Recording';$('input-format').textContent=edited?'48 kHz · 14-channel HeSuVi WAV':'48 kHz stereo · WAV';$('process').textContent=edited?'Align HRIR':'Process recording';$('intro').textContent=edited?'Choose an edited 14-channel HeSuVi WAV, then select Align HRIR. The Apple timing reference loads automatically.':'Choose an unedited stereo recording of the supplied 7.1 Dirac stimulus, then select Process recording. The Apple timing reference loads automatically.';updateOverride();busy(false);}
  $('input-type').onchange=()=>{$('allow-truncation').checked=false;invalidate();updateMode();};fileInput.onchange=()=>{if(fileInput.files.length)choose(fileInput.files);};
  const drop=$('drop-zone');drop.ondragover=e=>{e.preventDefault();drop.classList.add('dragging');};drop.ondragleave=()=>drop.classList.remove('dragging');drop.ondrop=e=>{e.preventDefault();drop.classList.remove('dragging');if(!running)choose(e.dataTransfer.files);};
  window.addEventListener('dragover',e=>e.preventDefault());window.addEventListener('drop',e=>e.preventDefault());
  $('cancel').onclick=()=>{stop();$('status').textContent='Processing canceled.';};
  $('reset-editor').onclick=()=>{invalidate();files=[];form.reset();fileInput.value='';$('file-name').textContent='Drop WAV files here';$('advanced').open=false;$('reference-section').open=false;$('analysis').open=false;$('time-range').value='10';$('processing-details').open=false;updateMode();busy(false);};
  function updateOverride(){const enabled=$('override').checked&&$('input-type').value!=='edited';$('extraction-settings').hidden=!enabled;$('pre').disabled=!enabled;$('tail').disabled=!enabled;}
  $('override').onchange=()=>{invalidate();updateOverride();};
  for(const id of ['pre','tail','allow-missing-lfe','ignore-leading-audio'])$(id).addEventListener('input',invalidate);
  form.onsubmit=async e=>{
    e.preventDefault();if(!files.length||!available||assetLoading||!referenceFile||!stimulusBuffer||running)return;
    const mode=$('input-type').value;
    const options=$('override').checked&&mode!=='edited'?{pre_samples:Number($('pre').value),tail_samples:Number($('tail').value)}:{pre_samples:0,tail_samples:24000};
    options.allow_missing_lfe=mode==='capture'&&$('allow-missing-lfe').checked;
    options.ignore_leading_audio=mode==='capture'&&$('ignore-leading-audio').checked;
    if(!Number.isSafeInteger(options.pre_samples)||!Number.isSafeInteger(options.tail_samples)||options.pre_samples<0||options.tail_samples<1||options.pre_samples+options.tail_samples>48000){error('Enter whole sample counts with a total of at most 48,000 samples.');return;}
    const selected=files.slice(),allowTruncation=$('allow-truncation').checked,selectedReference=referenceFile;
    invalidate();busy(true);const id=run;
    let reference;try{reference=await selectedReference.arrayBuffer();}catch{if(id===run){busy(false);error('The reference file could not be read. Reload the reference files.');}return;}
    for(let i=0;i<selected.length&&id===run;i++){
      const selectedFile=selected[i];$('status').textContent=`Processing ${i+1} of ${selected.length}: ${selectedFile.name}`;
      const outcome=await processOne(selectedFile,mode,options,reference,allowTruncation,id);
      if(id!==run)return;
      const result={name:selectedFile.name,...outcome};
      prepareDownload(result);results.push(result);
      if(selected.length>1)renderResult(i);
      else if(result.type==='done')await selectResult(i);
      if(outcome.type==='warning'&&selected.length===1){$('warning').textContent=outcome.message;$('warning').hidden=false;$('continue-truncation').hidden=false;}
      if(outcome.type==='error'&&selected.length===1)error(outcome.message);
    }
    if(id===run){busy(false);if(selected.length>1)showBatchStatus();else if(results[0]?.type==='warning')$('status').textContent='Alignment needs confirmation.';}
  };
  async function processOne(selected,mode,options,reference,allowTruncation,id){
    if(selected.size>128*1048576)return {type:'error',message:'This WAV exceeds the 128 MiB input limit.'};
    let buffer;try{buffer=await selected.arrayBuffer();}catch{return {type:'error',message:'The file could not be read.'};}
    if(id!==run)return {type:'canceled'};
    return new Promise(resolve=>{
      pendingResolve=resolve;const finish=result=>{pendingResolve=null;resolve(result);};
      try{
        worker=new Worker(new URL('processor-worker.js?v=f4e7dd7a401d',location.href),{type:'module'});
        worker.onerror=()=>{worker?.terminate();worker=null;finish({type:'error',message:'The processing worker stopped unexpectedly. Reload the app and try again.'});};
        worker.onmessage=event=>{if(id!==run)return;const data=event.data;if(data.type==='progress')return;worker?.terminate();worker=null;finish(data);};
        const stimulus=stimulusBuffer.slice(0),ref=reference.slice(0);
        worker.postMessage({buffer,options,mode,reference:ref,stimulus,bundled:true,editedOptions:{allow_leading_truncation:allowTruncation}},[buffer,ref,stimulus]);
      }catch(err){worker?.terminate();worker=null;finish({type:'error',message:'The processing worker could not start: '+err.message});}
    });
  }
  function showBatchStatus(){
    const counts={done:0,warning:0,error:0};for(const result of results)counts[result.type]++;
    $('status').textContent=`${counts.done} completed, ${counts.warning} pending confirmation, ${counts.error} failed.`;
  }
  function renderResult(index){
    const list=$('batch-list'),result=results[index],row=document.createElement('div');
    $('batch-results').hidden=false;row.className='batch-row';item(row,'strong',result.name);
    if(result.type==='done'){
      const inspect=item(row,'button','Inspect');inspect.type='button';inspect.onclick=()=>selectResult(index);
      inspect.setAttribute('aria-label',`Inspect ${result.name}`);
      for(const [key,label,suffix] of [['wav','Download WAV','.wav'],['prefix','Download prefix','_negative_time_prefix.wav'],['report','Download report','.json']]){
        if(!result.links[key])continue;const a=item(row,'a',label);a.className='button';a.href=result.links[key];a.download=result.name.replace(/\.wav$/i,'')+'_HeSuVi'+suffix;
      }
    }else{
      item(row,'p',result.message||'Processing failed.');
      if(result.type==='warning'){
        const retry=item(row,'button','Align and trim leading samples');retry.type='button';retry.onclick=async()=>{
          if(running)return;busy(true);const id=run;$('status').textContent=`Aligning ${result.name}…`;
          let next;try{next=await processOne(files[index],'edited',{},await referenceFile.arrayBuffer(),true,id);}catch{next={type:'error',message:'The reference file could not be read.'};}
          if(id!==run)return;results[index]={name:result.name,...next};prepareDownload(results[index]);renderResult(index);busy(false);showBatchStatus();
        };
      }
    }
    if(list.children[index])list.children[index].replaceWith(row);else list.append(row);
  }
  function prepareDownload(result){
    if(result.type!=='done')return;
    result.report.input.filename=result.name;result.links={};
    const ex=result.report.extraction,view=new DataView(result.wav);result.report.output_channel_statistics=[];
    for(const [direction,channels] of Object.entries(routing))for(let ear=0;ear<2;ear++){const ch=channels[ear];let peak=0,sum=0,peakSample=0;for(let n=0;n<ex.output_frames;n++){const v=view.getFloat32(44+(n*14+ch)*4,true),a=Math.abs(v);sum+=v*v;if(a>peak){peak=a;peakSample=n;}}const rms=Math.sqrt(sum/ex.output_frames);result.report.output_channel_statistics.push({direction,ear:ear?'right':'left',channel:ch+1,peak,peak_dbfs:peak?20*Math.log10(peak):null,rms,rms_dbfs:rms?20*Math.log10(rms):null,peak_sample:peak?peakSample:null,peak_time_ms:peak?(peakSample-ex.pre_samples)/48:null});}
    for(const [key,type] of [['wav','audio/wav'],['prefix','audio/wav'],['report','application/json']]){
      if(!result[key])continue;const data=key==='report'?JSON.stringify(result.report,null,2):result[key];const blob=new Blob([data],{type});const url=URL.createObjectURL(blob);urls.push(url);result.links[key]=url;
      if(key==='wav')result.wavBlob=blob;
    }
    delete result.wav;delete result.prefix;
  }
  async function selectResult(index){
    const result=results[index],id=++inspection;
    try{const wav=await result.wavBlob.arrayBuffer();if(id===inspection)showResult(wav,result.report,result.name,result.links);}
    catch(err){if(id===inspection)error('The output could not be displayed. '+err.message);}
  }
  function item(parent,tag,text){const el=document.createElement(tag);el.textContent=text;parent.append(el);return el;}
  function db(value){return value===0?'−∞':(20*Math.log10(value)).toFixed(2);}
  function drawComparison(){
    const chart=$('comparison');
    chart.replaceChildren();
    if(!report)return;
    const key=$('comparison-measure').value;
    const timing=key==='peak_time_ms',unit=timing?'ms':'dBFS';
    const rows=report.output_channel_statistics;
    const values=rows.map(row=>row[key]).filter(Number.isFinite);
    const step=timing?1:10;
    const low=Math.floor(Math.min(timing?0:-10,...values)/step)*step;
    const high=Math.max(low+step,Math.ceil(Math.max(0,...values)/step)*step);
    const origin=timing?0:low;
    const position=value=>100*(value-low)/(high-low);
    $('comparison-scale').textContent=`Scale ${low} to ${high} ${unit}. ${timing?'Time is relative to the output origin.':'Both ears share the same level scale.'}`;
    for(const [direction,label] of Object.entries(labels)){
      const group=item(chart,'div','');group.className='comparison-group';
      item(group,'strong',label);
      for(const row of rows.filter(row=>row.direction===direction)){
        const value=row[key],valid=Number.isFinite(value);
        const lane=item(group,'div','');lane.className='comparison-lane';
        item(lane,'span',row.ear==='left'?'L':'R');
        const track=item(lane,'span','');track.className='comparison-track';track.setAttribute('aria-hidden','true');
        if(valid){
          const bar=item(track,'span','');bar.className=`comparison-bar ${row.ear}`;
          bar.style.left=`${position(Math.min(origin,value))}%`;
          bar.style.width=`${Math.abs(position(value)-position(origin))}%`;
        }
        item(lane,'span',valid?`${value.toFixed(timing?3:1)} ${unit}`:timing?'Unavailable':'Silent');
      }
    }
  }
  $('comparison-measure').onchange=drawComparison;
  function showResult(wav,result,name,links){
    spectrumCache=null;report=result;const ex=report.extraction;
    // The serializer emits interleaved IEEE float32 at the standard 44-byte offset.
    const view=new DataView(wav);audio=Array.from({length:14},()=>new Float32Array(ex.output_frames));
    for(let n=0;n<ex.output_frames;n++)for(let ch=0;ch<14;ch++)audio[ch][n]=view.getFloat32(44+(n*14+ch)*4,true);
    $('output-heading').textContent=files.length>1?name:'Output';$('channel-stats').replaceChildren();
    for(const {direction,ear,channel,peak,rms,peak_time_ms} of report.output_channel_statistics){
      const tr=document.createElement('tr');for(const value of [direction,ear==='right'?'Right':'Left',channel,db(peak),db(rms),peak_time_ms?.toFixed(3)??'Unavailable'])item(tr,'td',value);$('channel-stats').append(tr);
    }
    const stats=$('output-stats');stats.replaceChildren();for(const text of ['14 channels','48,000 Hz',`${ex.output_peak_dbfs.toFixed(2)} dBFS`,`${ex.output_frames.toLocaleString()} samples`,`Timing shift ${report.alignment.selected_shift_samples.toLocaleString()} samples`,`Common gain ${db(ex.gain_scalar)} dB`])item(stats,'li',text);
    const base=name.replace(/\.wav$/i,'')+'_HeSuVi';for(const [id,key,suffix] of [['download-wav','wav','.wav'],['download-prefix','prefix','_negative_time_prefix.wav'],['download-report','report','.json']]){if(links[key]){$(id).href=links[key];$(id).download=base+suffix;}else $(id).removeAttribute('href');}$('download-prefix').hidden=!links.prefix;
    $('diagnostics').replaceChildren();item($('diagnostics'),'p',`One common shift aligns the measured median pair peak to reference sample ${report.alignment.reference_median_peak_samples}. Direction and ear timing are preserved. Reference: ${report.alignment.reference_source==='measured_wav'?'analyzed WAV':'saved calibration'}.`);
    const omitted=ex.window_qa.filter(row=>row.post_window_energy_fraction>0);if(omitted.length)item($('diagnostics'),'p','Energy beyond the extraction end: '+omitted.map(row=>`${row.label} ${(row.post_window_energy_fraction*100).toPrecision(3)}%`).join('; ')+'. Increase response length to retain more of the tail.');
    if(report.detection?.lfe_status)item($('diagnostics'),'p',report.detection.lfe_status==='missing'?'LFE was missing. All seven directional events matched the schedule.':'LFE was detected.');if(report.detection?.ignored_leading_events)item($('diagnostics'),'p',`Ignored ${report.detection.ignored_leading_events} leading events.`);if(report.leading_audio_override)item($('diagnostics'),'p','The leading audio override was applied.');
    item($('diagnostics'),'pre',JSON.stringify({detection:report.detection,leading_audio_override:report.leading_audio_override,ignored_leading_audio:report.ignored_leading_audio,alignment:report.alignment,extraction:report.extraction,leading_samples:report.leading_samples,base_stimulus:report.base_stimulus},null,2));
    $('plots').replaceChildren();for(const direction of Object.keys(routing)){const figure=document.createElement('figure');item(figure,'figcaption',`${labels[direction]} (${direction})`);const canvas=document.createElement('canvas');canvas.dataset.direction=direction;canvas.setAttribute('role','img');canvas.setAttribute('aria-label',`${labels[direction]} left and right impulse responses; detailed values in output channel statistics.`);figure.append(canvas);$('plots').append(figure);}
    drawComparison();
    output.hidden=false;if(files.length===1)$('status').textContent=omitted.length?'Complete. See Processing details for energy beyond the extraction end.':'Complete.';drawPlots();
  }
  let frequencyView=false,spectrumCache=null;
  const responseTabs=[$('impulse-tab'),$('frequency-tab')];
  function selectResponseTab(index){
    frequencyView=index===1;
    responseTabs.forEach((tab,i)=>{
      tab.setAttribute('aria-selected',String(i===index));
      tab.tabIndex=i===index?0:-1;
    });
    $('response-panel').setAttribute('aria-labelledby',responseTabs[index].id);
    $('time-control').hidden=frequencyView;
    $('response-help').textContent=frequencyView
      ?'Magnitude of the full exported response. All directions share one decibel scale.'
      :'All plots use the same amplitude scale. Statistics use the complete output. Peak timing is the largest absolute sample in each ear.';
    drawPlots();
  }
  responseTabs.forEach((tab,index)=>{
    tab.onclick=()=>selectResponseTab(index);
    tab.onkeydown=event=>{
      const next={ArrowLeft:1-index,ArrowRight:1-index,Home:0,End:1}[event.key];
      if(next===undefined)return;
      event.preventDefault();selectResponseTab(next);responseTabs[next].focus();
    };
  });
  function magnitudeSpectrum(samples){
    const n=2**Math.ceil(Math.log2(Math.max(4096,samples.length)));
    const real=new Float64Array(n),imag=new Float64Array(n);
    real.set(samples);
    for(let i=1,j=0;i<n;i++){
      let bit=n>>1;
      while(j&bit){j^=bit;bit>>=1;}
      j^=bit;
      if(i<j)[real[i],real[j]]=[real[j],real[i]];
    }
    for(let size=2;size<=n;size*=2){
      const half=size/2;
      for(let k=0;k<half;k++){
        const phase=-2*Math.PI*k/size,cos=Math.cos(phase),sin=Math.sin(phase);
        for(let i=k;i<n;i+=size){
          const j=i+half,r=real[j]*cos-imag[j]*sin,q=real[j]*sin+imag[j]*cos;
          real[j]=real[i]-r;imag[j]=imag[i]-q;real[i]+=r;imag[i]+=q;
        }
      }
    }
    return Float64Array.from(real.subarray(0,n/2+1),(value,i)=>Math.hypot(value,imag[i]));
  }
  function drawFrequency(ctx,palette,canvas,l,t,r,b){
    if(!spectrumCache){
      const spectra=audio.map(magnitudeSpectrum);
      let peak=1;
      for(const spectrum of spectra)for(const value of spectrum)peak=Math.max(peak,value);
      spectrumCache={spectra,top:20*Math.ceil(Math.log10(peak))};
    }
    const {spectra,top}=spectrumCache;
    const x=hz=>l+(r-l)*Math.log(hz/20)/Math.log(1000);
    const y=db=>t+(b-t)*(top-db)/100;
    function grid(x1,y1,x2,y2){
      ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.stroke();
    }
    for(let level=top;level>=top-100;level-=20){
      grid(l,y(level),r,y(level));ctx.fillText(String(level),4,y(level)+4);
    }
    for(const hz of [20,100,1000,10000,20000]){
      grid(x(hz),t,x(hz),b);
      const label=hz<1000?String(hz):String(hz/1000)+'k';
      ctx.fillText(label,Math.min(x(hz),r-ctx.measureText(label).width),b+16);
    }
    ctx.fillText('Hz',l,b+30);ctx.fillText('dB',4,b+16);
    routing[canvas.dataset.direction].forEach((ch,ear)=>{
      const data=spectra[ch];
      ctx.beginPath();ctx.setLineDash(ear?[3,2]:[]);ctx.strokeStyle=ear?palette.right:palette.left;
      for(let pixel=0;pixel<=Math.ceil(r-l);pixel++){
        const fraction=Math.min(1,pixel/(r-l));
        const bin=20*1000**fraction*(data.length-1)/24000;
        const at=Math.floor(bin);
        const mag=data[at]+(data[at+1]-data[at])*(bin-at);
        const coordinate=y(Math.max(top-100,20*Math.log10(mag)));
        if(pixel===0)ctx.moveTo(l,coordinate);else ctx.lineTo(l+(r-l)*fraction,coordinate);
      }
      ctx.stroke();
    });
  }
  function drawPlots(){if(!audio||!$('analysis').open)return;const pre=report.extraction.pre_samples;const selected=$('time-range').value;const end=selected==='all'?audio[0].length:Math.min(audio[0].length,pre+Number(selected)*48);
    for(const canvas of $('plots').querySelectorAll('canvas')){
      const palette=window.HesuviPalette;const w=canvas.clientWidth,h=canvas.clientHeight,dpr=window.devicePixelRatio||1;canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);const ctx=canvas.getContext('2d');ctx.scale(dpr,dpr);const l=46,r=w-12,t=12,b=h-32,pw=r-l,ph=b-t;ctx.font='12px "Roboto Flex",sans-serif';ctx.fillStyle=palette.muted;ctx.strokeStyle=palette.grid;ctx.lineWidth=1;
      canvas.setAttribute('aria-label',`${labels[canvas.dataset.direction]} left and right ${frequencyView?'frequency':'impulse'} responses.`);
      if(frequencyView){drawFrequency(ctx,palette,canvas,l,t,r,b);continue;}
      const y=v=>t+(1-v/.8)*ph/2;
      for(const a of [-.8,0,.8]){ctx.beginPath();ctx.moveTo(l,y(a));ctx.lineTo(r,y(a));ctx.stroke();ctx.fillText(a.toFixed(1),4,y(a)+4);}
      ctx.fillText(`${(-pre/48).toFixed(1)} ms`,l,b+22);const last=`${((end-1-pre)/48).toFixed(1)} ms`;ctx.fillText(last,r-ctx.measureText(last).width,b+22);
      routing[canvas.dataset.direction].forEach((ch,ear)=>{ctx.setLineDash(ear?[3,2]:[]);const path=new Path2D(),data=audio[ch];
        if(end<=pw*2){for(let n=0;n<end;n++){const x=l+n/(Math.max(end-1,1))*pw;if(n===0)path.moveTo(x,y(data[n]));else path.lineTo(x,y(data[n]));}}
        else{for(let px=0;px<Math.ceil(pw);px++){const from=Math.floor(px/pw*end),to=Math.min(end,Math.max(from+1,Math.floor((px+1)/pw*end)));let min=Infinity,max=-Infinity;for(let n=from;n<to;n++){min=Math.min(min,data[n]);max=Math.max(max,data[n]);}path.moveTo(l+px,y(min));path.lineTo(l+px,y(max));}}
        ctx.strokeStyle=ear?palette.right:palette.left;ctx.globalAlpha=.18;ctx.lineWidth=2.6;ctx.stroke(path);ctx.globalAlpha=1;ctx.lineWidth=1.5;ctx.stroke(path);ctx.strokeStyle=ear?palette.reflectionRight:palette.reflectionLeft;ctx.globalAlpha=.35;ctx.lineWidth=.5;ctx.stroke(path);ctx.globalAlpha=1;ctx.setLineDash([]);
      });
    }
  }
  updateMode();if(available)loadReferences();
  $('analysis').addEventListener('toggle',drawPlots);$('time-range').onchange=drawPlots;window.addEventListener('resize',drawPlots);document.addEventListener('appearancechange',drawPlots);window.addEventListener('pagehide',()=>{stop();clearResult();});
})();

