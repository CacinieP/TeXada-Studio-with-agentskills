const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const assert = require('node:assert/strict');
const {webcrypto, createHash} = require('node:crypto');
const hash = text => createHash('sha256').update(text, 'utf8').digest('hex');

// Exercise the page's own handlers offline; no browser or remote API calls.
const html = fs.readFileSync(process.argv[2] || path.join(__dirname, 'studio.html'), 'utf8');
const stylesheet = fs.readFileSync(path.join(__dirname, 'static', 'editor', 'studio.css'), 'utf8');
const templates = require('./static/editor/templates.js');
const script = html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
const elements = new Map();
function eventTarget() {
  const registrations = new Map(), listeners = new Map();
  return {listeners, addEventListener(type,callback) {
    const callbacks=registrations.get(type) || [];
    if(!callbacks.includes(callback))callbacks.push(callback);
    registrations.set(type,callbacks);
    listeners.set(type,event=>{for(const listener of [...(registrations.get(type)||[])])listener(event);});
  }, removeEventListener(type,callback) {
    if(!callback){registrations.delete(type);listeners.delete(type);return;}
    const remaining=(registrations.get(type)||[]).filter(listener=>listener!==callback);
    if(remaining.length)registrations.set(type,remaining);else{registrations.delete(type);listeners.delete(type);}
  }};
}
const documentEvents=eventTarget(),windowEvents=eventTarget();
const documentListeners = documentEvents.listeners;
const windowListeners = windowEvents.listeners;
function classes(value = '') {
  const values = new Set(value.split(/\s+/).filter(Boolean));
  return {
    add: (...items) => items.forEach(x=>values.add(x)), remove: (...items) => items.forEach(x=>values.delete(x)), contains: x => values.has(x),
    toggle(x, force = !values.has(x)) { force ? values.add(x) : values.delete(x); return force; },
  };
}
// A small structural DOM, shared by all behavior checks. Focus and containment
// follow the actual page hierarchy, including closed details and dialogs.
const domNodes=[],nodeStack=[],voidTags=new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr']);
function matchesSelector(node,selector) {
  return selector.split(',').some(part=>{
    let value=part.trim();
    const negatives=[...value.matchAll(/:not\(([^)]+)\)/g)].map(match=>match[1]);
    value=value.replace(/:not\([^)]+\)/g,'');
    if(negatives.some(negative=>matchesSelector(node,negative)))return false;
    if(value.includes(':disabled')&&!node.disabled)return false;
    if(value.includes(':enabled')&&node.disabled)return false;
    value=value.replace(/:(?:disabled|enabled)/g,'');
    const tag=value.match(/^[A-Za-z][\w-]*/)?.[0];
    if(tag&&node.tagName!==tag.toUpperCase())return false;
    for(const match of value.matchAll(/#([\w-]+)/g))if(node.id!==match[1])return false;
    for(const match of value.matchAll(/\.([\w-]+)/g))if(!node.classList.contains(match[1]))return false;
    for(const match of value.matchAll(/\[([\w-]+)(?:\s*=\s*["']?([^\]"']*)["']?)?\]/g)) {
      if(!node.hasAttribute(match[1]))return false;
      if(match[2]!==undefined&&node.getAttribute(match[1])!==match[2])return false;
    }
    return true;
  });
}
function visible(node) {
  for(let current=node;current;current=current.parentElement) {
    if(current.hidden||current.classList.contains('hide')||current.classList.contains('closed')||current.style.display==='none')return false;
    if(current.classList.contains('collapsed')&&current.id!=='bottom')return false;
    if(current.tagName==='DIALOG'&&!current.open)return false;
    if(current.tagName==='DETAILS'&&!current.open) {
      const summary=current.children.find(child=>child.tagName==='SUMMARY');
      if(!summary?.contains(node))return false;
    }
  }
  return true;
}
// Resolve simple selectors from the shipped CSS at a viewport width. This is
// sufficient to detect a mobile min-height overriding the collapsed pane; the
// real-browser checks remain responsible for full layout and raster rendering.
function cssAt(node,width) {
  const values=new Map();let order=0;
  function collect(css) {
    let cursor=0;
    while(cursor<css.length) {
      const opening=css.indexOf('{',cursor);if(opening<0)break;
      const header=css.slice(cursor,opening).trim();let closing=opening+1,depth=1;
      while(closing<css.length&&depth){if(css[closing]==='{')depth++;if(css[closing]==='}')depth--;closing++;}
      const body=css.slice(opening+1,closing-1);cursor=closing;
      if(header.startsWith('@media')) {
        const max=header.match(/max-width\s*:\s*(\d+)px/)?.[1],min=header.match(/min-width\s*:\s*(\d+)px/)?.[1];
        if((max||min)&&(!max||width<=Number(max))&&(!min||width>=Number(min)))collect(body);
        continue;
      }
      if(header.startsWith('@'))continue;
      for(const selector of header.split(',')) {
        const simple=selector.trim(),structure=simple.replace(/\[[^\]]+\]/g,'');
        if(!/^[#.]/.test(simple)||/[\s>+~:]/.test(structure)||!matchesSelector(node,simple))continue;
        const specificity=100*(simple.match(/#/g)||[]).length+10*((simple.match(/\./g)||[]).length+(simple.match(/\[/g)||[]).length);
        for(const declaration of body.split(';')) {
          const colon=declaration.indexOf(':');if(colon<0)continue;
          const property=declaration.slice(0,colon).trim(),raw=declaration.slice(colon+1).trim();
          const important=/!important\s*$/.test(raw),value=raw.replace(/\s*!important\s*$/,'').trim(),previous=values.get(property);
          const next={value,important,specificity,order:order++};
          if(!previous||(important&&!previous.important)||(important===previous.important&&(specificity>previous.specificity||(specificity===previous.specificity&&next.order>previous.order))))values.set(property,next);
        }
      }
    }
  }
  collect(stylesheet.replace(/\/\*[\s\S]*?\*\//g,''));
  return Object.fromEntries([...values].map(([property,entry])=>[property,entry.value]));
}
const markup=html.slice(0,html.indexOf('<script'));
for(const tag of markup.matchAll(/<\/?([A-Za-z][\w:-]*)\b[^>]*>/g)) {
  const name=tag[1].toLowerCase();
  if(tag[0].startsWith('</')){const at=nodeStack.map(node=>node.tagName.toLowerCase()).lastIndexOf(name);if(at>=0)nodeStack.length=at;continue;}
  const attrs=Object.fromEntries([...tag[0].matchAll(/([\w-]+)="([^"]*)"/g)].map(match=>[match[1],match[2]]));
  for(const boolean of ['disabled','hidden','open','checked'])if(new RegExp('\\s'+boolean+'(?=\\s|>|/)').test(tag[0]))attrs[boolean]='';
  const events=eventTarget(),style=Object.fromEntries((attrs.style||'').split(';').filter(Boolean).map(pair=>pair.split(':').map(value=>value.trim())));
  const node={id:attrs.id||'',tagName:name.toUpperCase(),attrs,children:[],parentElement:nodeStack.at(-1)||null,
    classList:classes(attrs.class),style,listeners:events.listeners,dataset:Object.fromEntries(Object.entries(attrs).filter(([key])=>key.startsWith('data-')).map(([key,value])=>[key.slice(5).replace(/-([a-z])/g,(_,letter)=>letter.toUpperCase()),value])),
    disabled:Object.hasOwn(attrs,'disabled'),hidden:Object.hasOwn(attrs,'hidden'),open:Object.hasOwn(attrs,'open'),checked:Object.hasOwn(attrs,'checked'),
    textContent:'',_innerHTML:'',value:attrs.value||'',offsetWidth:1000,isConnected:true,
    get innerHTML(){return this._innerHTML;},
    set innerHTML(val){this._innerHTML=String(val);for(const m of this._innerHTML.matchAll(/\bid="([\w-]+)"/g))if(!elements.has(m[1]))elements.set(m[1],{id:m[1],tagName:'DIV',attrs:{id:m[1]},children:[],parentElement:this,classList:classes(''),style:{},textContent:'',innerHTML:''});},
    setAttribute(key,value){attrs[key]=String(value);if(['disabled','hidden','open','checked'].includes(key))this[key]=true;},
    getAttribute(key){if(key.startsWith('data-')){const field=key.slice(5).replace(/-([a-z])/g,(_,letter)=>letter.toUpperCase());if(Object.hasOwn(this.dataset,field))return this.dataset[field];}return Object.hasOwn(attrs,key)?attrs[key]:null;},
    hasAttribute(key){return ['disabled','hidden','open','checked'].includes(key)?this[key]:this.getAttribute(key)!==null;},
    removeAttribute(key){delete attrs[key];if(['disabled','hidden','open','checked'].includes(key))this[key]=false;},
    addEventListener:events.addEventListener,removeEventListener:events.removeEventListener,
    contains(child){for(let current=child;current;current=current.parentElement)if(current===this)return true;return false;},
    replaceChildren(...items){this.children=items.map(item=>typeof item==='string'?{tagName:'#TEXT',textContent:item,innerHTML:item,parentElement:this}:(item.parentElement=this,item));this.innerHTML=this.children.map(c=>c.outerHTML||c.innerHTML||c.textContent||'').join('');this.textContent=this.children.map(c=>c.textContent||'').join('');},
    matches(selector){return matchesSelector(this,selector);},
    closest(selector){for(let current=this;current;current=current.parentElement)if(matchesSelector(current,selector))return current;return null;},
    querySelectorAll(selector){return domNodes.filter(child=>child!==this&&this.contains(child)&&matchesSelector(child,selector));},
    querySelector(selector){return this.querySelectorAll(selector)[0]||null;},
    focus(){if(!this.disabled&&visible(this)){context.document.activeElement=this;this.focused=true;}},
    click(){if(this.disabled)return;const event={target:this,currentTarget:this,preventDefault(){},stopPropagation(){}};const result=this.onclick?.(event);this.listeners.get('click')?.(event);return result;},
    showModal(){this.open=true;},close(){this.open=false;},scrollIntoView(){},
    getClientRects(){return visible(this)?[{width:100,height:30}]:[];},
    getBoundingClientRect:()=>({left:0,top:0,right:1000,bottom:1000,width:1000,height:1000})
  };
  Object.defineProperty(node,'offsetParent',{get:()=>visible(node)?node.parentElement:null});
  node.parentElement?.children.push(node);domNodes.push(node);if(node.id)elements.set(node.id,node);
  if(!voidTags.has(name)&&!tag[0].endsWith('/>'))nodeStack.push(node);
}
const get = id => elements.get(id);
function model(value) {
  return { value, version: 1, disposed: false, undoHistory:[], redoHistory:[], getValue() { return this.value; },
    getVersionId() { return this.version; },
    setValue(v) { this.value = v; this.version++; this.undoHistory=[]; this.redoHistory=[]; },
    getFullModelRange() { return {start:0,end:this.value.length}; },
    pushStackElement() {},
    pushEditOperations(_selections, [edit]) {
      assert.deepEqual(edit.range, this.getFullModelRange());
      this.undoHistory.push(this.value); this.redoHistory=[]; this.value=edit.text; this.version++;
    },
    canUndo() { return this.undoHistory.length > 0; },
    canRedo() { return this.redoHistory.length > 0; },
    undo() { this.redoHistory.push(this.value); this.value=this.undoHistory.pop(); this.version++; },
    redo() { this.undoHistory.push(this.value); this.value=this.redoHistory.pop(); this.version++; },
    getOffsetAt(p) { return this.value.split('\n').slice(0, p.lineNumber - 1).reduce((n, s) => n + s.length + 1, 0) + p.column - 1; },
    dispose() { this.disposed = true; } };
}
function editor(value = '') {
  return {
    model: model(value), disposed: false,
    getModel() { return this.model; }, getValue() { return this.model.getValue(); },
    setValue(value) { this.model.setValue(value); this.position=null; },
    getPosition() { return this.position || {lineNumber:1,column:(this.cursor || 0)+1}; },
    getSelection() { const p=this.getPosition(); return this.selection || {getStartPosition:()=>p,getEndPosition:()=>p}; },
    getSelections() { return [this.getSelection()]; },
    options:{}, layout() {}, updateOptions(options) { this.options={...this.options,...options}; }, revealLineInCenter(line) { this.line = line; }, setPosition(position) { this.position=position; }, focus() { this.focused=true;context.document.activeElement=this===context.testEditor?get('editor'):get('diff'); },
    getAction(id) { return {run:async()=>{this.lastAction=id;}}; },
    dispose() { this.disposed = true; },
  };
}
const monaco = { editor: {
  createModel: model,
  createDiffEditor: () => ({
    modified: editor(), disposed: false,
    setModel(models) { this.models = models; this.modified.model = models.modified; },
    getModifiedEditor() { return this.modified; },
    layout() {}, dispose() { this.disposed = true; },
  }),
} };
const amdRequire = () => {};
let loaderConfig;
amdRequire.config = config => { loaderConfig = config; };
const legacyPreferences=new Map([
  ['texada.rightpanelCollapsed','true'],['texada.rightpanelWidth','0px'],['texada.logHeight','0px'],
]);
const context = vm.createContext({
  URLSearchParams, URL, Blob, TextEncoder, crypto:webcrypto, require: amdRequire, monaco,
  location: { search: '' },
  window: { innerWidth:1440,innerHeight:900,addEventListener:windowEvents.addEventListener,TeXadaTemplates:templates,
    matchMedia(query){const max=Number(query.match(/max-width:\s*(\d+)px/)?.[1]||Infinity);return {matches:this.innerWidth<=max,media:query,addEventListener(){},removeEventListener(){}};} },
  document: {
    getElementById: get,
    createElement(tag){
      const el={id:'',tagName:String(tag).toUpperCase(),attrs:{},children:[],parentElement:null,classList:classes(''),style:{},textContent:'',innerHTML:'',alt:'',src:'',href:'',download:'',
        setAttribute(k,v){this.attrs[k]=String(v);this[k]=String(v);},getAttribute(k){return Object.hasOwn(this.attrs,k)?this.attrs[k]:null;},
        click(){},
        get outerHTML(){const a={...this.attrs};if(this.src)a.src=this.src;if(this.alt)a.alt=this.alt;const pairs=Object.entries(a).map(([k,v])=>`${k}="${String(v).replace(/"/g,'&quot;')}"`).join(' ');return `<${this.tagName.toLowerCase()}${pairs?' '+pairs:''}>`;}};
      return el;
    },
    documentElement:domNodes.find(node=>node.tagName==='HTML'),body:domNodes.find(node=>node.tagName==='BODY'),
    querySelectorAll:selector=>domNodes.filter(node=>matchesSelector(node,selector)),
    querySelector:selector=>domNodes.find(node=>matchesSelector(node,selector))||null,
    addEventListener:documentEvents.addEventListener,removeEventListener:documentEvents.removeEventListener,
  },
  ResizeObserver: class { observe() {} },
  fetch: async () => ({ ok: true, json: async () => ({ files: [], host:'PRIVATE-HOST-SENTINEL',platform:'PRIVATE-PLATFORM-SENTINEL',mem:'' }) }),
  localStorage:{getItem:key=>legacyPreferences.get(key)??null,setItem:(key,value)=>legacyPreferences.set(key,String(value))},
  setTimeout: fn => fn(), clearTimeout() {}, alert: message => { throw new Error(message); },
});
const run = source => vm.runInContext(source, context);
new vm.Script(script);
run(script);
const pageLoadFiles = run('loadFiles');
const pageCompilePreview = run('compilePreview');
const pageAnalyze = run('analyze');
const pageRestoreJob = run('restoreJob');
const pageDownload = run('download');
const pageFixHandler = get('btnFix').onclick;
windowListeners.get('load')();

const testWatchdog = setTimeout(() => { console.error("Studio behavior test did not complete"); process.exitCode = 1; }, 10000);
(async () => {
  await Promise.resolve(); await Promise.resolve();
  assert.equal(get('rightpanel').classList.contains('closed'),true,'Agent drawer starts closed');
  assert.equal(get('btnAgent').getAttribute('aria-expanded'),'false');
  assert.equal(get('activityAgent').getAttribute('aria-expanded'),'false');
  assert.equal(get('bottom').classList.contains('collapsed'),true,'problems and log start folded');
  assert.equal(get('btnProblems').getAttribute('aria-expanded'),'false');
  assert.equal(get('btnLog').getAttribute('aria-expanded'),'false');
  assert.equal(get('workflowPanel').open,false,'advanced Agent controls remain optional');
  assert.equal(get('exportMenu').classList.contains('hide'),true);
  assert.equal(get('btnPdf').disabled,true,'uncompiled PDF remains visible but unavailable');
  assert.equal(get('btnPdf').classList.contains('hide'),false);
  assert.equal(get('sidebar').classList.contains('collapsed'),false,'desktop document navigation is visible');
  assert.equal(get('rightpanel').style.width,'320px','legacy zero-width preference cannot hide an opened drawer');
  assert.notEqual(get('bottom').style.height,'0px','legacy zero log height is not imported');
  for(const node of domNodes)assert.doesNotMatch(node.textContent+node.innerHTML,/PRIVATE-(?:HOST|PLATFORM)-SENTINEL/,'device details never enter workspace chrome');

  run("showCenter('diff'); gotoLine(3);");
  assert.equal(run('diffShown'), false, 'uninitialized diff must not become active');
  assert.equal(get('duo').classList.contains('hide'), false);
  context.testEditor = editor('original');
  run('editor = testEditor; gotoLine(3);');
  assert.equal(context.testEditor.line, 3);

  context.result = { fixed_content: 'fixed', original_sha256:hash('original'), candidate_sha256:hash('fixed'), requires_review:true,
    problems_after: [], compile_before: { ok: true }, compile_after: { ok: true } };
  await run("applyResult(result)");
  assert.equal(get('rightpanel').classList.contains('closed'),false,'new candidates automatically reveal their review controls');
  assert.equal(get('btnAgent').getAttribute('aria-expanded'),'true');
  run("showCenter('diff'); gotoLine(7);");
  assert.equal(run('diffShown'), true, 'successful repair must enable diff');
  assert.equal(run('currentContent()'), 'fixed');
  assert.equal(run('diffEditor.getModifiedEditor().line'), 7);
  assert.equal(get('duo').classList.contains('hide'), true);
  assert.equal(get('diff').classList.contains('hide'), false);
  assert.equal(get('tab-diff').getAttribute('aria-disabled'), 'false');

  const oldDiff = run('diffEditor');
  const oldOriginal = run('origModel');
  const oldModified = run('modModel');
  let finishFile;
  context.fileRequest = () => new Promise(resolve => { finishFile = resolve; });
  run('j = fileRequest; loadFiles = async () => {}; analyze = async () => {}; compilePreview = async () => {};');
  get('pvImgWrap').innerHTML='<img src="/api/studio/preview/old-document.png">';
  get('pvLog').textContent='old document compiler failure';get('pvLog').classList.remove('hide');
  const loading = run("loadFile('other.tex')");
  assert.doesNotMatch(get('pvImgWrap').innerHTML,/<img/,'opening another document removes the previous PDF even while its file request is pending');
  assert.equal(get('pvLog').textContent,'','switching documents clears the previous compiler log');
  assert.equal(get('pvLog').classList.contains('hide'),true);
  assert.equal(oldDiff.disposed && oldOriginal.disposed && oldModified.disposed, true);
  assert.equal(run('diffShown'), false, 'file switch leaves diff immediately');
  assert.equal(run('diffEditor === null && origModel === null && modModel === null'), true);
  assert.equal(get('btnDiff').disabled, true);
  assert.equal(get('tab-diff').getAttribute('aria-disabled'), 'true');
  run("showCenter('diff'); gotoLine(5);");
  assert.equal(run('diffShown'), false);
  finishFile({ content: 'other file' });
  await loading;
  assert.equal(context.testEditor.getValue(), 'other file');
  context.result.original_sha256 = hash("other file");
  await run("applyResult(result)");
  run("showCenter('diff');");
  assert.equal(run('diffShown'), true, 'new file can get its own valid diff');

  let downloaded;
  context.captureDownload = (name, blob) => { downloaded = {name, blob}; };
  context.traceResult = { ...context.result, model: null, model_calls: 0, skill_mode: 'on',
    edits: [], elapsed_seconds: 1, trace: [{action: 'CANDIDATE_REJECTED', candidate: 'x+'}] };
  run('download = captureDownload; lastResult = traceResult; $("btnReport").onclick();');
  const report = await downloaded.blob.text();
  assert.match(report, /实际模型请求：0；模型：本次未调用/);
  assert.match(report, /CANDIDATE_REJECTED/);
  assert.match(report, /不表示人工已经采用/);


  // Every adoption is tied to the original editor version and full source hash.
  function resultFor(source, fixed) {
    return {requires_review:true, fixed_content:fixed, original_sha256:hash(source), candidate_sha256:hash(fixed),
            problems_after:[], compile_before:{ok:true}, compile_after:{ok:true}};
  }
  const same = resultFor('other file','other file');
  context.noEditResult = {...same, problems_after:[{type:'formula',status:'NEEDS_HUMAN',line:15,reason:'unclosed_math'}],
    compile_before:{compile_ok:false,log:'error: main.tex:15: Missing $ inserted'},
    compile_after:{compile_ok:false,log:'error: !File ended while scanning use of section'}};
  await run('applyResult(noEditResult)');
  assert.equal(run('diffShown'),false);
  assert.equal(get('btnAccept').disabled,true);
  assert.equal(get('btnReject').disabled,true);
  assert.equal(get('btnReport').disabled,false);
  assert.match(get('reviewHint').textContent,/未生成修改.*1 项/);
  assert.match(get('problems').innerHTML,/需人工/);
  assert.match(get('pvStatus').textContent,/File ended while scanning/);
  assert.match(get('pvLog').textContent,/File ended while scanning/);

  context.cleanNoEditResult = same;
  await run('applyResult(cleanNoEditResult)');
  assert.match(get('reviewHint').textContent,/检查完成.*未生成修改/);
  assert.match(get('pvStatus').textContent,/检查完成.*未生成修改/);
  context.failedNoEditResult = {...same, compile_after:{compile_ok:false,log:'error: main.tex:4: Missing right'}};
  await run('applyResult(failedNoEditResult)');
  assert.match(get('reviewHint').textContent,/原文编译未通过/);
  assert.match(get('pvStatus').textContent,/main.tex:4/);

  context.testEditor.setValue('source');
  context.guardResult = resultFor('source','candidate');
  await run('applyResult(guardResult)');
  context.testEditor.setValue('new user edit');
  await get('btnAccept').onclick();
  assert.equal(context.testEditor.getValue(),'new user edit','stale normal candidate must not overwrite user edit');
  assert.equal(get('btnAccept').disabled,true);
  context.testEditor.setValue('source');
  context.guardResult = resultFor('source','candidate');
  await run('applyResult(guardResult)');
  context.testEditor.setValue('temporary'); context.testEditor.setValue('source');
  await get('btnAccept').onclick();
  assert.equal(context.testEditor.getValue(),'source','edit then revert still changes revision');
  await run('applyResult(guardResult)');
  const beforeVersion=context.testEditor.model.version;
  await get('btnAccept').onclick();
  assert.equal(context.testEditor.getValue(),'candidate');
  assert.equal(get('btnSave').disabled,false,'accepted candidate must be immediately saveable');
  await get('btnAccept').onclick();
  assert.equal(context.testEditor.model.version,beforeVersion+1,'duplicate adoption must not apply again');
  const historyModel=context.testEditor.model;
  context.testEditor.setValue('earlier source');
  historyModel.pushEditOperations([], [{range:historyModel.getFullModelRange(),text:'manually edited'}]);
  context.historyCandidate=resultFor('manually edited','candidate line one\ncandidate line two');
  await run('applyResult(historyCandidate)');
  await get('btnAccept').onclick();
  await get('btnUndo').onclick();
  assert.equal(context.testEditor.getValue(),'manually edited','one undo reverses the entire candidate');
  await get('btnUndo').onclick();
  assert.equal(context.testEditor.getValue(),'earlier source','manual edits remain in the history before the candidate');
  await get('btnRedo').onclick();
  await get('btnRedo').onclick();
  assert.equal(context.testEditor.getValue(),'candidate line one\ncandidate line two');
  assert.equal(context.historyCandidate.local_decision,'accept');
  context.testEditor.setValue('different document');
  run('updateHistoryControls()');
  assert.equal(get('btnUndo').disabled,true,'replacing the loaded document resets its history');


  function handoffResult(body) {
    const points=Array.from(body.content), range=body.source_range;
    const original=points.slice(range.start,range.end).join(''), candidate=original+'1';
    const fixed=points.slice(0,range.start).join('')+candidate+points.slice(range.end).join('');
    const binding={input_hash:hash(original),parent_revision:null,candidate_hash:hash(candidate),current_revision:1};
    return {...resultFor(body.content,fixed), source_revision:body.revision, handoff_transfer_id:body.transfer_id,
      handoff:{schema_version:1,transfer_id:body.transfer_id,document_sha256:hash(body.content),input_sha256:hash(original),
               source_range:range, original_latex:original, expected_revision:body.revision, checkpoint:'MiniCPM-V-4.7-1B',
               status:'review_required',candidate,candidate_sha256:hash(candidate),parent_revision:null,candidate_revision:1,
               review:{id:'test-review',status:'pending',binding}}};
  }
  run('handoffEnabled=true');
  context.testEditor.setValue('😀 prefix $x+$ suffix');
  context.testEditor.cursor=context.testEditor.getValue().indexOf('x+');
  let transferBody, handoffProposal, decisionCalls=0;
  context.handoffWire=async (url,options) => {
    const body=JSON.parse(options.body);
    if(url.startsWith('/api/studio/handoff?')) {
      transferBody=body; handoffProposal=handoffResult(body); return handoffProposal;
    }
    decisionCalls++;
    return {transfer_id:handoffProposal.handoff_transfer_id,decision:body.decision,
            review:{...handoffProposal.handoff.review,status:body.decision==='accept'?'accepted':'rejected'},
            original_sha256:handoffProposal.original_sha256,candidate_sha256:handoffProposal.candidate_sha256,
            source_revision:handoffProposal.source_revision};
  };
  run('j=handoffWire');
  await get('btnHandoff').onclick();
  assert.equal(transferBody.source_range.encoding,'unicode-codepoints');
  assert.equal(transferBody.source_range.start,Array.from(transferBody.content.slice(0,transferBody.content.indexOf('x+'))).length);
  assert.equal(context.testEditor.getValue(),'😀 prefix $x+$ suffix','handoff response creates a candidate buffer only');
  await get('btnAccept').onclick();
  assert.equal(context.testEditor.getValue(),'😀 prefix $x+1$ suffix');
  await get('btnAccept').onclick();
  assert.equal(decisionCalls,1,'duplicate handoff adoption must not post again');

  // An edit while either handoff or review HTTP is pending preserves the new source.
  context.testEditor.setValue('😀 prefix $x+$ suffix');
  context.testEditor.cursor=context.testEditor.getValue().indexOf('x+');
  let finishHandoff, notifyHandoff;
  const sawHandoff=new Promise(resolve=>{notifyHandoff=resolve;});
  context.deferredHandoff=(url,options)=>new Promise(resolve=>{
    const body=JSON.parse(options.body);finishHandoff=()=>resolve(handoffResult(body));notifyHandoff();
  });
  run('j=deferredHandoff');
  const pendingHandoff=get('btnHandoff').onclick();
  await sawHandoff;
  context.testEditor.setValue('edited during handoff'); finishHandoff();
  await pendingHandoff;
  assert.equal(context.testEditor.getValue(),'edited during handoff');
  assert.equal(run('lastResult'),null);

  context.testEditor.setValue('😀 prefix $x+$ suffix');
  context.testEditor.cursor=context.testEditor.getValue().indexOf('x+');
  run('j=handoffWire'); await get('btnHandoff').onclick();
  let finishDecision, notifyDecision;
  const sawDecision=new Promise(resolve=>{notifyDecision=resolve;});
  context.deferredDecision=(url,options)=>new Promise(resolve=>{
    const body=JSON.parse(options.body);
    finishDecision=()=>resolve({transfer_id:handoffProposal.handoff_transfer_id,decision:body.decision,
      review:{...handoffProposal.handoff.review,status:'accepted'},original_sha256:handoffProposal.original_sha256,
      candidate_sha256:handoffProposal.candidate_sha256,source_revision:handoffProposal.source_revision});
    notifyDecision();
  });
  run('j=deferredDecision');
  const pendingDecision=get('btnAccept').onclick();await sawDecision;
  context.testEditor.setValue('edited during review');finishDecision();await pendingDecision;
  assert.equal(context.testEditor.getValue(),'edited during review','post-request source/version check must prevent stale adoption');

  context.testEditor.setValue('😀 prefix $x+$ suffix');
  context.testEditor.cursor=context.testEditor.getValue().indexOf('x+');
  run('j=handoffWire');await get('btnHandoff').onclick();
  await get('btnReject').onclick();
  assert.equal(context.testEditor.getValue(),'😀 prefix $x+$ suffix');
  assert.equal(run('lastResult.local_decision'),'reject');

  // A saved snapshot may finish after new typing; never mark the newer text saved.
  context.testEditor.setValue('draft snapshot');
  run("showCenter('edit'); curName='saved.tex'; savedContent='previous'; savedHash='previous-hash';");
  let saveRequest, finishSave, notifySave;
  const sawSave = new Promise(resolve => { notifySave=resolve; });
  context.saveWire=(url,options)=>new Promise(resolve=>{ saveRequest=JSON.parse(options.body);finishSave=()=>resolve({name:'saved.tex',sha256:hash('draft snapshot')});notifySave(); });
  run('j=saveWire');
  const saving=run('saveDocument()');await sawSave;
  context.testEditor.setValue('new typing');finishSave();await saving;
  assert.equal(saveRequest.expected_sha256,'previous-hash');
  assert.equal(run('savedContent'),'draft snapshot');
  assert.equal(run('isDirty()'),true);
  assert.equal(context.testEditor.getValue(),'new typing');

  // File names render as data and text, never as executable inline handlers.
  context.listWire=async()=>({files:['<img src=x onerror=alert(1)>.tex']});run('j=listWire');
  await pageLoadFiles();
  assert.match(get('files').innerHTML,/&lt;img/);
  assert.doesNotMatch(get('files').innerHTML,/<img|onclick=/);

  // A PDF without raster support remains downloadable, bound to its actual source.
  context.testEditor.setValue('compiled source');run("curName='saved.tex'; showCenter('edit');");
  context.previewWire=async()=>({compile_ok:true,preview_ok:false,ok:false,tag:'live-a',pdf:'/api/studio/pdf/saved.tex/live-a',pages:[],log:'raster unavailable'});
  run('j=previewWire');await pageCompilePreview('compiled source');
  assert.equal(get('btnPdf').disabled,false);
  let pdfFetches=0;
  context.fetch=async()=>{pdfFetches++;return {ok:true,blob:async()=>new Blob(['PDF'])};};
  await get('btnPdf').onclick();assert.equal(pdfFetches,1);
  context.testEditor.setValue('edited after compilation');
  await get('btnPdf').onclick();assert.equal(pdfFetches,1,'stale PDF must not be fetched');
  get('pvImgWrap').innerHTML='<img src="/api/studio/preview/previous-document.png">';
  get('pvLog').textContent='previous document compiler log';get('pvLog').classList.remove('hide');
  run('invalidatePreview()');assert.equal(run('lastPreviewTag'),null);
  assert.equal(get('btnPdf').disabled,true);
  assert.equal(get('btnPdf').classList.contains('hide'),false,'invalid PDF stays discoverable in export menu');
  assert.doesNotMatch(get('pvImgWrap').innerHTML,/<img/,'invalidating a version removes its stale page, not just its export binding');
  assert.equal(get('pvLog').textContent,'','previous-document compiler details must not remain attached to the new version');
  assert.equal(get('pvLog').classList.contains('hide'),true);

  context.testEditor.setValue('line one\nline two');
  context.locatedFailure=async()=>({compile_ok:false,log:'compiled stderr',diagnostic:{line:2,message:'Undefined control sequence'}});
  run('j=locatedFailure');
  await pageCompilePreview('line one\nline two');
  assert.equal(get('btnCompileLocation').hidden,false);
  assert.equal(get('btnCompileLocation').textContent,'转到第 2 行');
  get('btnCompileLocation').onclick();
  assert.equal(context.testEditor.position.lineNumber,2);
  context.testEditor.setValue('different source');
  get('btnCompileLocation').onclick();
  assert.equal(context.testEditor.position,null,'a stale location does not move the cursor');
  run('invalidatePreview()');
  assert.equal(get('btnCompileLocation').hidden,true);
  context.unlocatedFailure=async()=>({compile_ok:false,log:'error: included.tex:2: failure',diagnostic:null});
  run('j=unlocatedFailure');
  await pageCompilePreview('different source');
  assert.equal(get('btnCompileLocation').hidden,true);
  assert.match(get('pvLog').textContent,/included.tex/);

  // Even a response whose PDF bytes arrive later must keep its source binding.
  context.testEditor.setValue('PDF A');run("curName='a.tex';showCenter('edit');lastPreviewTag='live-a';previewBinding={name:'a.tex',content:'PDF A',pdf:'/api/studio/pdf/a.tex/live-a'};setPdfAvailable(true);");
  let finishPdf,notifyPdf;const sawPdf=new Promise(resolve=>{notifyPdf=resolve;});let raceDownloads=0;
  context.captureRaceDownload=()=>{raceDownloads++;};run('download=captureRaceDownload');
  context.fetch=async()=>({ok:true,blob:()=>new Promise(resolve=>{finishPdf=()=>resolve(new Blob(['A PDF']));notifyPdf();})});
  const downloading=get('btnPdf').onclick();await sawPdf;
  context.testEditor.setValue('PDF B');run("curName='b.tex';fileEpoch++;");finishPdf();await downloading;
  assert.equal(raceDownloads,0,'late PDF must not be saved with another document name');

  // Document mutations freeze controls and preserve any concurrent editor change.
  context.testEditor.setValue('rename original');
  run("curName='rename-a.tex';savedContent='rename original';savedHash='hash-a';documentOrigin='local';");
  context.prompt=()=> 'rename-b.tex';
  let finishRename,notifyRename;const sawRename=new Promise(resolve=>{notifyRename=resolve;});
  context.renameWire=(url,options)=>new Promise(resolve=>{assert.match(url,/rename/);finishRename=()=>resolve({name:'rename-b.tex'});notifyRename();});
  run('j=renameWire');const renaming=get('btnRename').onclick();await sawRename;
  assert.equal(run('busy'),true);assert.equal(get('btnNew').disabled,true);
  context.testEditor.setValue('NEW DURING RENAME');finishRename();await renaming;
  assert.equal(context.testEditor.getValue(),'NEW DURING RENAME');
  assert.equal(run('curName'),'rename-a.tex');assert.equal(run('isDirty()'),true);assert.equal(run('busy'),false);
  context.prompt=()=> 'created.tex';
  let finishCreate,notifyCreate;const sawCreate=new Promise(resolve=>{notifyCreate=resolve;});
  context.createWire=()=>new Promise(resolve=>{finishCreate=()=>resolve({name:'created.tex'});notifyCreate();});
  run('j=createWire');const creating=get('btnNew').onclick();await sawCreate;
  context.testEditor.setValue('NEW DURING CREATE');finishCreate();await creating;
  assert.equal(context.testEditor.getValue(),'NEW DURING CREATE');assert.equal(run('curName'),'rename-a.tex');
  assert.equal(run('isDirty()'),true);assert.equal(run('busy'),false);

  // One-click Tectonic install posts to the tools endpoint and reports the outcome.
  context.toolsWire=url=>{assert.match(url,/api\/studio\/tools\/install/);return Promise.resolve({ok:true,version:'0.17.0',path:'/Users/example/.texada/bin/tectonic',tools:{tectonic:true,pdftoppm:false}});};
  run('j=toolsWire');
  await run('installLocalTools()');
  assert.match(get('installToolsHint').textContent,/已安装 Tectonic 0\.17\.0/,'success is reported next to the button');
  assert.equal(get('btnInstallTools').disabled,true,'button stays disabled after a successful install');
  context.toolsWire=()=>Promise.reject(new Error('SHA256 校验失败'));
  run('j=toolsWire');
  await run('installLocalTools()');
  assert.equal(get('btnInstallTools').disabled,false,'a failed install re-enables the button');
  assert.match(get('installToolsHint').textContent,/安装失败/,'failure reason is shown inline');

  // Bundled/ready local tools disable install buttons and suppress misleading Homebrew prompts.
  run('toolInstallNotice=""');
  run('displayConfig({base_url:"http://127.0.0.1:53374/v1",model:"minicpm-v4.7-1b-q4_k_m",local_mode:true,model_available:true,tools:{tectonic:true,pdftoppm:true,pdfinfo:true}})');
  assert.equal(get('btnInstallTools').disabled,true,'bundled tectonic disables the download button');
  assert.match(get('btnInstallTools').textContent,/已就绪/,'bundled tectonic button shows ready label');
  assert.equal(get('btnInstallPoppler').disabled,true,'bundled poppler disables the install button');
  assert.match(get('btnInstallPoppler').textContent,/已就绪/,'bundled poppler button shows ready label');
  assert.match(get('installToolsHint').textContent,/无需额外安装/,'bundled tools hint states no extra install is needed');
  assert.doesNotMatch(get('installToolsHint').textContent,/Homebrew/,'ready desktop tools do not tell the user to use Homebrew');
  run('displayConfig({base_url:"http://127.0.0.1:8080/v1",model:"minicpm-v4.7-1b-q4_k_m",local_mode:true,model_available:null,tools:{tectonic:false,pdftoppm:false,pdfinfo:false}})');
  assert.equal(get('btnInstallTools').disabled,false,'missing tectonic re-enables download button');
  assert.equal(get('btnInstallPoppler').disabled,false,'missing poppler re-enables install button');
  assert.match(get('installToolsHint').textContent,/Homebrew/,'missing tools restore on-demand install instructions');

  // The template picker lists the shipped skeletons and creates from them verbatim.
  context.testEditor.setValue('template base');run("savedContent='template base';documentOrigin='local';");
  get('btnNewFromTemplate').onclick();
  assert.equal(get('templateDialog').open,true,'sidebar button opens the template picker');
  assert.match(get('templateList').innerHTML,/data-template-id="exam-paper"/,'picker lists shipped templates');
  context.prompt=()=> 'from-template.tex';
  let templateBody=null;
  context.createWire=(url,requestOptions)=>{templateBody=JSON.parse(requestOptions.body);return Promise.resolve({name:'from-template.tex'});};
  run('j=createWire');
  await run('createFromTemplate("exam-paper")');
  assert.equal(templateBody && templateBody.name,'from-template.tex','template creation posts the chosen file name');
  assert.equal(templateBody && templateBody.content,templates.list().find(template=>template.id==='exam-paper').content,'create posts the shipped template verbatim');
  assert.equal(get('templateDialog').open,false,'picker closes after creation');
  assert.equal(run('busy'),false);
  get('btnTemplateClose').onclick();
  assert.equal(get('templateDialog').open,false);

  context.testEditor.setValue('delete original');run("savedContent='delete original';documentOrigin='local';");context.confirm=()=>true;
  let finishDelete,notifyDelete;const sawDelete=new Promise(resolve=>{notifyDelete=resolve;});
  context.deleteWire=(url)=>url.includes('/delete?') ? new Promise(resolve=>{finishDelete=()=>resolve({ok:true});notifyDelete();}) : Promise.resolve({files:['remaining.tex']});
  run('j=deleteWire');const deleting=get('btnDelete').onclick();await sawDelete;
  context.testEditor.setValue('NEW DURING DELETE');finishDelete();await deleting;
  assert.equal(context.testEditor.getValue(),'NEW DURING DELETE');assert.equal(run('curName'),'rename-a.tex');

  context.testEditor.setValue('upload original');run("savedContent='upload original';j=async()=>({ok:true});");
  let finishRead,notifyRead;const sawRead=new Promise(resolve=>{notifyRead=resolve;});
  const uploadEvent={target:{value:'selected',files:[{name:'uploaded.tex',size:20,text:()=>new Promise(resolve=>{finishRead=()=>resolve('uploaded content');notifyRead();})}]}};
  const uploading=get('fileInput').onchange(uploadEvent);await sawRead;
  context.testEditor.setValue('NEW DURING UPLOAD');finishRead();await uploading;
  assert.equal(context.testEditor.getValue(),'NEW DURING UPLOAD');assert.equal(run('curName'),'rename-a.tex');

  context.testEditor.setValue('ocr original');run("savedContent='ocr original';");get('ocrName').value='ocr-new.tex';get('ocrCandidate').value='OCR source';
  let finishOcrCreate,notifyOcrCreate;const sawOcrCreate=new Promise(resolve=>{notifyOcrCreate=resolve;});
  context.ocrCreateWire=()=>new Promise(resolve=>{finishOcrCreate=()=>resolve({ok:true});notifyOcrCreate();});
  run('j=ocrCreateWire');const ocrCreating=get('btnOcrCreate').onclick();await sawOcrCreate;
  context.testEditor.setValue('NEW DURING OCR CREATE');finishOcrCreate();await ocrCreating;
  assert.equal(context.testEditor.getValue(),'NEW DURING OCR CREATE');assert.equal(run('curName'),'rename-a.tex');
  assert.equal(run('isDirty()'),true);assert.equal(run('busy'),false);

  // A late compile for earlier text cannot enable export for current edits.
  context.testEditor.setValue('pending compile');
  let finishCompile, notifyCompile;const sawCompile=new Promise(resolve=>{notifyCompile=resolve;});
  context.compileWire=()=>new Promise(resolve=>{finishCompile=()=>resolve({compile_ok:true,tag:'live-b',pdf:'/api/studio/pdf/saved.tex/live-b',pages:[]});notifyCompile();});
  run('j=compileWire');const compiling=pageCompilePreview('pending compile');await sawCompile;
  context.testEditor.setValue('newer edit');finishCompile();await compiling;
  assert.equal(run('previewBinding'),null,'late compilation must not bind newer editor content');

  // Normal candidate decisions persist before changing the editor.
  context.testEditor.setValue('review original');
  context.persistedResult={...resultFor('review original','review candidate'),job_id:'a'.repeat(32)};
  await run('applyResult(persistedResult)');let decisions=0;
  context.reviewWire=async(url,options)=>{const body=JSON.parse(options.body);decisions++;assert.match(url,/jobs\/a{32}\/decision/);return {job_id:'a'.repeat(32),decision:body.decision,original_sha256:hash('review original'),candidate_sha256:hash('review candidate')};};
  run('j=reviewWire');await get('btnReject').onclick();
  assert.equal(decisions,1);assert.equal(context.testEditor.getValue(),'review original');
  assert.equal(run('previewBinding'),null);

  // Testing a draft model address must never save or replace active configuration.
  get('modelBaseUrl').value='http://127.0.0.1:8080/v1';get('modelName').value='draft-model';
  const activeModelLabel=get('sb-model').textContent;let probeCalls=0;
  context.probeWire=async(url,options)=>{assert.match(url,/\/probe\?/);assert.equal(JSON.parse(options.body).model,'draft-model');probeCalls++;return {model_available:true,model:'draft-model'};};
  run('j=probeWire');await get('btnTestModel').onclick();
  assert.equal(probeCalls,1);assert.equal(get('sb-model').textContent,activeModelLabel,'probe must not display draft model as active');
  run('ocrFile=null');context.oversizeImage={name:'too-large.png',type:'image/png',size:13*1024*1024};
  run('chooseOcrFile(oversizeImage)');assert.equal(run('ocrFile'),null,'OCR file size must match 12 MiB server limit');

  // OCR has its own request lifecycle; it must never freeze the source editor
  // or let a second/obsolete response replace an edited review candidate.
  context.FileReader=class {
    readAsDataURL(){this.result='data:image/png;base64,AA==';this.onload();}
  };
  context.ocrA={name:'A.png',type:'image/png',size:100};
  context.ocrB={name:'B.png',type:'image/png',size:100};
  const ocrRequests=[];
  context.ocrWire=(url,options)=>new Promise((resolve,reject)=>{
    assert.match(url,/\/import\?/);ocrRequests.push({body:JSON.parse(options.body),resolve,reject});
  });
  const flushOcr=async()=>{await Promise.resolve();await Promise.resolve();};
  const recognized=(name,content)=>({name,content,requires_review:true});
  run("j=ocrWire;busy=false;ocrReviewActive=false;closeDialog('ocrDialog');openImportPanel();chooseOcrFile(ocrA);");
  get('ocrPages').value='1';
  const ocrPendingA=get('btnOcr').onclick();await flushOcr();
  assert.equal(ocrRequests.length,1);assert.equal(ocrRequests[0].body.name,'A.png');
  assert.equal(run('ocrRunning'),true);assert.equal(run('busy'),false);
  context.testEditor.setValue('source edit during OCR');
  run('chooseOcrFile(ocrB);lockDocumentMutation(false);');
  assert.equal(get('btnOcr').disabled,true,'choosing B or a document unlock cannot release the OCR lock');
  await get('btnOcr').onclick();await flushOcr();
  assert.equal(ocrRequests.length,1,'calling the disabled handler directly cannot start OCR B');
  get('ocrName').value='manual-review.tex';get('ocrCandidate').value='manual review edits';
  ocrRequests[0].resolve(recognized('A.tex','obsolete A'));await ocrPendingA;
  assert.equal(get('ocrName').value,'manual-review.tex');assert.equal(get('ocrCandidate').value,'manual review edits');
  assert.equal(get('ocrDialog').open,false,'an obsolete result cannot reopen review');
  assert.equal(context.testEditor.getValue(),'source edit during OCR','OCR leaves source edits intact');
  assert.equal(run('ocrRunning'),false);assert.equal(get('btnOcr').disabled,false);
  assert.equal(run('ocrFile.name'),'B.png','finally restores availability for the current selected file');

  const ocrPendingB=get('btnOcr').onclick();await flushOcr();
  assert.equal(ocrRequests.length,2);assert.equal(ocrRequests[1].body.name,'B.png');
  ocrRequests[1].resolve(recognized('B.tex','candidate B'));await ocrPendingB;
  assert.equal(get('ocrDialog').open,true);assert.equal(get('btnOcr').disabled,true);
  get('ocrName').value='corrected-B.tex';get('ocrCandidate').value='corrected B';
  get('ocrCandidate').listeners.get('input')({});
  run('chooseOcrFile(ocrA)');await get('btnOcr').onclick();await flushOcr();
  assert.equal(ocrRequests.length,2,'an active review blocks another request even through direct invocation');
  assert.equal(get('ocrCandidate').value,'corrected B');assert.equal(get('ocrName').value,'corrected-B.tex');
  let reviewCancelled=false;
  get('ocrDialog').listeners.get('cancel')({preventDefault(){reviewCancelled=true;}});
  assert.equal(reviewCancelled,true);assert.equal(run('ocrReviewActive'),false);assert.equal(get('btnOcr').disabled,false);

  // Closing and reopening import keeps the old request locked until it settles,
  // while its late success/error has no permission to alter the new session.
  const ocrCancelled=get('btnOcr').onclick();await flushOcr();
  get('btnImportClose').onclick();run('openImportPanel();chooseOcrFile(ocrB)');
  await get('btnOcr').onclick();assert.equal(ocrRequests.length,3);assert.equal(get('btnOcr').disabled,true);
  const reopenedHint=get('ocrHint').textContent;
  ocrRequests[2].resolve(recognized('late-A.tex','late A after close'));await ocrCancelled;
  assert.equal(get('ocrDialog').open,false);assert.equal(get('ocrCandidate').value,'corrected B');
  assert.equal(get('ocrHint').textContent,reopenedHint,'late result cannot replace the current session hint');
  assert.equal(get('btnOcr').disabled,false);
  const ocrEscaped=get('btnOcr').onclick();await flushOcr();
  let importCancelled=false;
  get('importDialog').listeners.get('cancel')({target:get('ocrInput'),preventDefault(){assert.fail('file chooser cancellation must not close import');}});
  assert.equal(get('importDialog').open,true);
  get('importDialog').listeners.get('cancel')({target:get('importDialog'),preventDefault(){importCancelled=true;}});
  run('openImportPanel()');const cancelledHint=get('ocrHint').textContent;
  ocrRequests[3].reject(new Error('obsolete failure'));await ocrEscaped;
  assert.equal(importCancelled,true);assert.equal(get('ocrDialog').open,false);
  assert.equal(get('ocrHint').textContent,cancelledHint,'an obsolete error cannot replace session feedback');
  assert.equal(get('btnOcr').disabled,false);

  // A current request also checks review edits before writing its result.
  const ocrEdited=get('btnOcr').onclick();await flushOcr();
  get('ocrCandidate').value='review modified while awaiting result';get('ocrCandidate').listeners.get('input')({});
  ocrRequests[4].resolve(recognized('ignored.tex','must not replace review'));await ocrEdited;
  assert.equal(get('ocrCandidate').value,'review modified while awaiting result');
  assert.equal(get('ocrName').value,'corrected-B.tex');assert.equal(get('ocrDialog').open,false);
  assert.equal(get('btnOcr').disabled,false);

  const ocrFailed=get('btnOcr').onclick();await flushOcr();
  ocrRequests[5].reject(run("new Error('model unavailable')"));await ocrFailed;
  assert.equal(run('ocrRunning'),false);assert.equal(get('btnOcr').disabled,false,'a current failure can be retried');
  assert.equal(get('ocrHint').textContent,'识别未完成：model unavailable');
  const ocrRetried=get('btnOcr').onclick();await flushOcr();
  assert.equal(ocrRequests[6].body.name,'B.png');
  ocrRequests[6].resolve({...recognized('retry.tex','retry candidate'),
    pages:[{page:1,formula_retry:{status:'unresolved',label:'Formula B'}}]});await ocrRetried;
  assert.equal(get('ocrFormulaWarning').hidden,false);
  assert.match(get('ocrFormulaWarning').textContent,/第 1 页「Formula B」.*漏掉.*首次识别/);
  assert.equal(get('ocrCandidate').value,'retry candidate');assert.equal(get('ocrName').value,'retry.tex');
  assert.equal(get('ocrDialog').open,true);assert.equal(run('busy'),false);
  run('presentOcrPages({pages:[{page:3,integral_retry:{status:"used"}},{page:4,integral_retry:{status:"unresolved"}}]},ocrB)');
  assert.equal(get('ocrFormulaWarning').hidden,false);
  assert.match(get('ocrFormulaWarning').textContent,/第 3 页已根据原图重读定积分.*第 4 页.*保留首次结果.*积分号和上下限/);
  assert.doesNotMatch(get('ocrFormulaWarning').textContent,/Formula B/);

  // The header suggestion can only change an untouched draft after an explicit click.
  context.headerRecord={content:"P\nold\nZ",pages:[{page:1,body:"old",fidelity:{
    candidate:"new",findings:[{line:1,message:"核对列数"}]}}]};
  get('ocrCandidate').value=context.headerRecord.content;
  run('presentOcrPages(headerRecord,ocrB)');
  assert.equal(get('btnOcrHeader').hidden,false);
  assert.match(get('ocrHeaderDiff').textContent,/− old\n\+ new/);
  assert.equal(get('ocrCandidate').value,"P\nold\nZ");
  get('btnOcrHeader').onclick();
  assert.equal(get('ocrCandidate').value,"P\nnew\nZ");
  assert.equal(get('btnOcrHeader').hidden,true);
  assert.equal(context.headerRecord.pages[0].body,"old");
  get('ocrCandidate').value="manual edit";
  get('btnOcrHeader').onclick();
  assert.equal(get('ocrCandidate').value,"manual edit");
  context.headerPages={pages:[...context.headerRecord.pages,{page:2,body:"other"}]};
  run('presentOcrPages(headerPages,ocrB)');
  get('btnOcrHeader').onclick();
  assert.equal(get('ocrPageBody').value,'new');
  assert.match(get('ocrCandidate').value,/new[\s\S]+other/);
  get('ocrSourcePage').value='2';get('ocrSourcePage').listeners.get('change')();
  assert.equal(get('ocrFidelity').hidden,true);

  // Bind the total to the build, not to the length of the initial URL list.
  run('previewPages=["/preview/p?page=1"];previewPage=59;bindPreview("book.tex","A",{page_base:"/preview/p",page_count:61,audit:{status:"review",findings:[{line:3,message:"<unknown>"}]}});');
  get('pvNext').onclick();
  assert.equal(get('pvPage').textContent,'61 / 61');
  assert.match(get('pvImgWrap').innerHTML,/page=61/);
  assert.equal(get('pvNext').disabled,true);
  assert.match(get('pdfAuditBody').textContent,/第 3 行.*<unknown>/);
  run('invalidatePreview()');
  assert.equal(get('pdfAudit').hidden,true);
  assert.equal(get('pdfAuditBody').textContent,'');

  // PDF page splitting: chosen ranges reach the request and the review dialog splits per page.
  run('cancelOcrReview();openImportPanel();chooseOcrFile(ocrA);');
  get('ocrStart').value='3';get('ocrPages').value='2';
  const ocrSplitPending=get('btnOcr').onclick();await flushOcr();
  assert.equal(ocrRequests.at(-1).body.page_start,3,'the chosen start page reaches the import request');
  assert.equal(ocrRequests.at(-1).body.max_pages,2);
  ocrRequests.at(-1).resolve({name:'split-doc.tex',content:'merged candidate',requires_review:true,
    pages:[{page:3,body:'page three body'},{page:4,body:'page four body'}],source_pages:6,has_more_pages:true});
  await ocrSplitPending;await flushOcr();
  assert.equal(get('ocrDialog').open,true);
  assert.equal(get('ocrFormulaWarning').hidden,true,'a new import clears the previous formula warning');
  assert.equal(get('ocrFormulaWarning').textContent,'');
  assert.equal(get('ocrPageSplitField').hidden,false,'multi-page results expose the split controls');
  assert.equal(get('btnOcrSplit').hidden,false);
  assert.equal(get('btnOcrMore').hidden,false);
  assert.match(get('btnOcrMore').textContent,/第 5 页起/,'continuation proposes the next batch');
  let askedToDiscard=false;
  context.confirm=()=>{askedToDiscard=true;return false;};
  get('btnOcrMore').onclick();
  assert.equal(askedToDiscard,true);
  assert.equal(get('ocrDialog').open,true,'declining continuation preserves the current batch');
  assert.equal(get('ocrStart').value,'3');
  delete context.confirm;
  assert.match(get('ocrPageList').innerHTML,/data-ocr-page="3"/,'page checkboxes are rendered');
  assert.equal(run('JSON.stringify(checkedOcrPageNumbers())'),'[3,4]');
  const togglePage=(page,checked)=>get('ocrPageList').listeners.get('change')({target:{checked,dataset:{ocrPage:String(page)}}});
  togglePage(4,false);
  assert.match(get('ocrCandidate').value,/page three body/);
  assert.doesNotMatch(get('ocrCandidate').value,/page four body/,'unchecked pages drop out of the merged candidate');
  assert.equal(get('ocrCandidate').value.split('\\clearpage').length-1,0,'a single remaining page has no page break');
  togglePage(3,false);
  assert.equal(get('ocrCandidate').value,'','unchecking all pages clears the stale generated candidate');
  assert.equal(get('btnOcrCreate').disabled,true);
  assert.equal(get('btnOcrSplit').disabled,true);
  togglePage(3,true);
  assert.equal(get('btnOcrCreate').disabled,false);
  const selectSource=number=>{
    get('ocrSourcePage').value=String(number);
    get('ocrSourcePage').listeners.get('change')();
  };
  const editBody=value=>{
    get('ocrPageBody').value=value;
    get('ocrPageBody').listeners.get('input')({});
  };
  const editMode=mode=>{
    get('ocrEditMode').value=mode;
    get('ocrEditMode').listeners.get('change')();
  };
  assert.equal(get('ocrPageBody').hidden,false);
  editBody('corrected page three');
  selectSource(4);
  assert.equal(get('ocrPageBody').value,'page four body');
  editBody('corrected page four');
  assert.doesNotMatch(get('ocrCandidate').value,/corrected page four/,'excluded page stays out of merged text');
  togglePage(4,true);
  selectSource(3);
  assert.equal(get('ocrPageBody').value,'corrected page three');
  editMode('document');
  assert.match(get('ocrCandidate').value,/corrected page three[\s\S]*corrected page four/);
  get('ocrCandidate').value='custom merged preamble';get('ocrCandidate').listeners.get('input')({});
  assert.equal(get('btnOcrSplit').disabled,true);
  assert.equal(get('ocrPageList').disabled,true);
  assert.equal(get('btnOcrCreate').disabled,false);
  await get('btnOcrSplit').onclick();
  context.confirm=()=>false;
  editMode('page');
  assert.equal(get('ocrEditMode').value,'document');
  assert.equal(get('ocrCandidate').value,'custom merged preamble');
  context.confirm=()=>true;
  editMode('page');
  assert.equal(get('ocrPageBody').value,'corrected page three');
  assert.equal(get('btnOcrSplit').disabled,false);
  delete context.confirm;
  context.testEditor.setValue('split base');run("savedContent='split base';documentOrigin='local';busy=false;");
  let splitCreates=[];
  context.createWire=(url,options)=>{
    if (url.includes('/files?')) return Promise.resolve({files:[]});
    if (url.includes('/file?')) return Promise.resolve({content:splitCreates.at(-1).at(-1).content,sha256:'last-page',origin:'local'});
    if (url.includes('/analyze?')) return Promise.resolve({problems:[]});
    if (url.includes('/preview?')) return Promise.resolve({compile_ok:false});
    assert.match(url,/\/create-split\?/);
    splitCreates.push(JSON.parse(options.body).documents);
    return splitCreates.length===1 ? Promise.reject(new Error('file conflict')) : Promise.resolve({ok:true});
  };
  run('j=createWire');
  get('ocrName').value='split-doc.tex';
  await get('btnOcrSplit').onclick();
  assert.equal(get('ocrDialog').open,true,'a failed batch leaves the review open');
  assert.match(get('ocrCandidate').value,/corrected page three/);
  await get('btnOcrSplit').onclick();
  assert.equal(splitCreates.length,2,'send one batch per attempt');
  assert.equal(get('ocrStart').value,'5','saving the batch prepares the next source page');
  const [firstPage,secondPage]=splitCreates[1];
  assert.deepEqual(splitCreates[1].map(body=>body.name),['split-doc-第3页.tex','split-doc-第4页.tex']);
  assert.match(firstPage.content,/corrected page three/);
  assert.doesNotMatch(firstPage.content,/corrected page four/);
  assert.match(secondPage.content,/corrected page four/);
  assert.match(firstPage.content,/\\begin\{document\}/,'split documents remain compilable');
  assert.match(firstPage.content,/\\end\{document\}/);

  // OCR review mounts the exact persisted source image and switches pages without
  // invoking the model again. Failed evidence stays visible as an explicit state.
  context.sourceRecord={id:'a'.repeat(32),name:'source.tex',content:'merged candidate',requires_review:true,
    pages:[{page:3,body:'page three body',width:640,height:480},{page:4,body:'page four body',width:640,height:480}],
    source_pages:6,has_more_pages:true};
  run('presentOcrPages(sourceRecord,ocrA);');
  assert.equal(get('ocrSourcePage').children.length,2);
  assert.equal(get('ocrSourcePage').value,'3');
  assert.equal(get('ocrSourcePage').disabled,false);
  assert.equal(get('ocrSourceImage').children.length,1);
  assert.equal(get('ocrSourceImage').children[0].tagName,'IMG');
  assert.equal(get('ocrSourceImage').children[0].alt,'OCR 导入原图第 3 页');
  assert.match(get('ocrSourceImage').children[0].src,/\/api\/studio\/import\/a{32}\/page\/3\/evidence\?token=/);
  get('ocrSourcePage').value='4';get('ocrSourcePage').listeners.get('change')();
  assert.match(get('ocrSourceImage').children[0].src,/\/page\/4\/evidence\?token=/);
  get('ocrSourceImage').children[0].onerror();
  assert.match(get('ocrSourceStatus').textContent,/原图加载失败/);
  assert.equal(get('ocrSourceImage').children.length,0);
  run('cancelOcrReview();');
  assert.equal(get('ocrSourcePage').disabled,true);
  assert.equal(get('ocrSourceImage').children.length,0);

  run('ocrReviewActive=true;openDialog("ocrDialog");');
  get('ocrName').value='retry.tex';get('ocrCandidate').value='retry candidate';
  run('savingDocument=true');await get('btnOcrCreate').onclick();
  assert.equal(get('ocrDialog').open,true,'waiting for source save cannot close an uncreated review');
  assert.equal(get('ocrCandidate').value,'retry candidate');assert.equal(ocrRequests.length,8);
  run('savingDocument=false');
  get('btnOcrCancel').onclick();get('btnImportClose').onclick();

  // Cancellation during local file reading must not later send the old file.
  let finishOcrRead;
  context.FileReader=class {
    readAsDataURL(){finishOcrRead=()=>{this.result='data:image/png;base64,AA==';this.onload();};}
  };
  run('openImportPanel();chooseOcrFile(ocrA)');const ocrReading=get('btnOcr').onclick();
  get('btnImportClose').onclick();run('openImportPanel();chooseOcrFile(ocrB)');
  await get('btnOcr').onclick();assert.equal(get('btnOcr').disabled,true);
  finishOcrRead();await ocrReading;
  assert.equal(ocrRequests.length,8,'cancelled file reading cannot send an obsolete model request');
  assert.equal(get('ocrCandidate').value,'retry candidate');assert.equal(get('ocrDialog').open,false);
  assert.equal(get('btnOcr').disabled,false);get('btnImportClose').onclick();

  // TeX outlines exclude comments and literal regions without shifting line positions.
  context.outlineSource=String.raw`% \section{Commented}
\section[Short]{A \textbf{nested {title}}}
\subsection{Second \% literal}
\begin{verbatim}
\section{Inside verbatim}
\end{verbatim}
\verb|\section{Inside verb}| \section*{Visible starred}
\begin{minted}{tex}
\section{Inside minted}
\end{minted}
\\section{Escaped command}
\subsubsection{你好 <script>}
`;
  const outline=run('extractDocumentOutline(outlineSource)');
  assert.deepEqual(Array.from(outline,entry=>[entry.label,entry.line,entry.level]),[
    ['A nested title',2,1],['Second % literal',3,2],['Visible starred',7,1],['你好 <script>',12,3],
  ]);
  assert.equal(outline[2].starred,true);
  assert.equal(run("extractDocumentOutline('\\\\section{Unclosed').length"),0);
  context.testEditor.setValue(context.outlineSource);run("showCenter('edit');updateOutline();jumpToOutline(1)");
  assert.equal(context.testEditor.position.lineNumber,3);
  assert.match(get('outline').innerHTML,/&lt;script&gt;/);
  assert.doesNotMatch(get('outline').innerHTML,/<script>/);

  // Preferences apply to Monaco and persist, without touching source text.
  const beforePreferences=context.testEditor.getValue();
  get('prefFontSize').value='19';get('prefFontSize').listeners.get('change')();
  get('prefWordWrap').checked=false;get('prefWordWrap').listeners.get('change')();
  get('prefMinimap').checked=true;get('prefMinimap').listeners.get('change')();
  assert.equal(context.testEditor.options.fontSize,19);
  assert.equal(context.testEditor.options.wordWrap,'off');
  assert.equal(context.testEditor.options.minimap.enabled,true);
  assert.equal(context.testEditor.getValue(),beforePreferences);
  get('btnEditorReset').onclick();assert.equal(context.testEditor.options.wordWrap,'on');
  assert.equal(context.testEditor.options.minimap.enabled,false);
  assert.equal(context.testEditor.options.fontSize,15);

  // Statistics count Unicode characters and reflect cursor and selection positions.
  context.testEditor.setValue('你好 x\nabc');
  context.testEditor.position={lineNumber:2,column:3};
  context.testEditor.selection={getStartPosition:()=>({lineNumber:1,column:1}),getEndPosition:()=>({lineNumber:1,column:3})};
  run('updateEditorStatus()');assert.equal(get('sb-position').textContent,'行 2，列 3');
  assert.equal(get('sb-selection').textContent,'已选 2 字符');
  assert.equal(run("editorStatistics('😀汉 a').characters"),4);
  context.testEditor.selection=null;

  // A real command list filters, navigates, executes Monaco actions and restores focus.
  let restoredFocus=0;context.document.activeElement={isConnected:true,focus(){restoredFocus++;context.document.activeElement=this;}};
  context.imeShortcut={isComposing:true,metaKey:true,shiftKey:true,key:'P',preventDefault:()=>{throw new Error('IME shortcut intercepted');}};
  run('handleGlobalEditorKey(imeShortcut)');assert.equal(run('commandPaletteOpen'),false);
  context.commandShortcut={metaKey:true,shiftKey:true,key:'P',preventDefault(){},stopPropagation(){}};
  run('handleGlobalEditorKey(commandShortcut)');assert.equal(run('commandPaletteOpen'),true);
  const initialCommand=run('selectedCommand');run('moveCommandSelection(1)');
  assert.notEqual(run('selectedCommand'),initialCommand);
  get('commandInput').value='查找和替换';get('commandInput').listeners.get('input')();
  assert.equal(run('filteredCommands.length'),1);
  context.safariImeEnter={key:'Enter',isComposing:false,keyCode:229,preventDefault(){throw new Error('IME confirmation intercepted');}};
  const actionBeforeIme=context.testEditor.lastAction;
  run('handleGlobalEditorKey(safariImeEnter)');
  assert.equal(run('commandPaletteOpen'),true,'Safari IME confirmation keeps the command palette open');
  assert.equal(context.testEditor.lastAction,actionBeforeIme,'confirming Chinese text must not execute the selected command');
  await run('executeCommand()');assert.equal(context.testEditor.lastAction,'editor.action.startFindReplaceAction');
  assert.equal(run('commandPaletteOpen'),false);assert.equal(restoredFocus,1);
  const focusBeforeReopening=context.document.activeElement;
  run('openCommandPalette()');context.escapeCommand={key:'Escape',preventDefault(){},stopPropagation(){}};
  run('handleGlobalEditorKey(escapeCommand)');assert.equal(run('commandPaletteOpen'),false);
  assert.equal(context.document.activeElement,focusBeforeReopening,'Escape restores focus after an editor action has moved it');
  get('btnFind').onclick();assert.equal(context.testEditor.lastAction,'actions.find');
  assert.equal(get('tab-edit').getAttribute('role'),'tab');
  assert.equal(get('tab-edit').getAttribute('aria-selected'),'true');
  assert.match(html,/src="\/static\/brand\/texada-studio\.png"/);
  assert.match(html,/href="\/static\/brand\/texada-studio-favicon\.png"/);
  assert.match(html,/src="\/static\/editor\/latex\.js"/);
  assert.match(get('btnSave').innerHTML,/<svg[^>]+aria-hidden="true"/);

  // Cursor and selection updates reuse full-text statistics and outline for one model version.
  let statisticsScans=0,outlineScans=0;
  context.originalStatistics=run('editorStatistics');context.originalOutlineExtractor=run('extractDocumentOutline');
  context.countedStatistics=(...args)=>{statisticsScans++;return context.originalStatistics(...args);};
  context.countedOutline=(...args)=>{outlineScans++;return context.originalOutlineExtractor(...args);};
  run('editorStatistics=countedStatistics;extractDocumentOutline=countedOutline;');
  context.testEditor.setValue(String.raw`\section{Cache regression}`+'\nA longer document line.'.repeat(10000));
  run("showCenter('edit');updateOutline();updateEditorStatus();");
  for(let i=1;i<=30;i++){context.testEditor.position={lineNumber:i,column:1};run('updateEditorStatus();updateOutline();');}
  assert.equal(statisticsScans,1,'moving cursor must not rescan full text statistics');
  assert.equal(outlineScans,1,'moving cursor must not re-extract document outline');
  context.testEditor.setValue(String.raw`\section{Changed version}`);
  run('updateEditorStatus();updateOutline();updateEditorStatus();updateOutline();');
  assert.equal(statisticsScans,2,'edited model version must rebuild cached statistics once');
  assert.equal(outlineScans,2,'edited model version must rebuild outline once');
  run('editorStatistics=originalStatistics;extractDocumentOutline=originalOutlineExtractor;');

  get('sepE').listeners.get('mousedown')({ target: { closest: () => get('sepBtnE') }, preventDefault() { throw new Error('button started drag'); } });
  assert.equal(documentListeners.has('mousemove'), false);
  get('sepBtnE').onclick();
  assert.equal(get('previewPane').classList.contains('collapsed'), true);
  assert.equal(get('previewPane').style.overflow, 'hidden');
  get('sepBtnE').onclick();
  assert.equal(get('previewPane').classList.contains('collapsed'), false);
  assert.equal(get('previewPane').style.width, '50%');
  get('sepBtnE').onclick();
  get('sepE').listeners.get('mousedown')({ preventDefault() {} });
  documentListeners.get('mousemove')({ clientX: 600 });
  documentListeners.get('mouseup')();
  assert.equal(get('previewPane').classList.contains('collapsed'), false);
  assert.notEqual(get('previewPane').style.overflow, 'hidden');
  assert.equal(get('previewPane').style.width, '40%');

  // Activity controls operate the actual navigator, editor actions and dialogs.
  function pressKey(key,extra={}) {
    const event={key,target:context.document.activeElement,defaultPrevented:false,
      preventDefault(){this.defaultPrevented=true;},stopPropagation(){},...extra};
    documentListeners.get('keydown')?.(event);return event;
  }
  context.window.innerWidth=1440;
  run("toggleAgentDrawer(false,null,false);toggleNavigator(true,null,false);toggleBottomPanel('log',false);showCenter('edit');");
  get('activityDocuments').click();
  assert.equal(get('sidebar').classList.contains('collapsed'),true);
  assert.equal(get('activityDocuments').getAttribute('aria-expanded'),'false');
  get('activityDocuments').click();
  assert.equal(get('sidebar').classList.contains('collapsed'),false);
  assert.equal(get('activityDocuments').getAttribute('aria-expanded'),'true');
  get('activityAgent').click();
  assert.equal(get('rightpanel').classList.contains('closed'),false);
  assert.equal(get('btnAgent').getAttribute('aria-expanded'),'true');
  assert.equal(get('rightpanel').style.width,'320px','legacy collapsed widths cannot survive an explicit open');
  get('btnAgent').click();
  assert.equal(get('rightpanel').classList.contains('closed'),true);
  get('activitySearch').click();
  assert.equal(context.testEditor.lastAction,'actions.find');
  get('activityOcr').click();
  assert.equal(get('importDialog').open,true,'OCR activity opens the usable import dialog');
  get('btnImportClose').click();assert.equal(get('importDialog').open,false);
  get('activitySettings').click();assert.equal(get('editorSettingsDialog').open,true);
  get('btnEditorDone').click();assert.equal(get('editorSettingsDialog').open,false);

  // Background checks update counts; only an explicit check expands problems.
  context.testEditor.setValue('check source');run("curName='check.tex';savedContent='check source';");
  context.analysisWire=async()=>({problems:[{type:'formula',line:3,status:'RETRY',latex:'x+'}],summary:{formula:1,table:0}});
  run('j=analysisWire;');
  await pageAnalyze({reveal:false});
  assert.equal(String(get('probCount').textContent),'1');
  assert.equal(get('bottom').classList.contains('collapsed'),true,'startup checks do not seize editor space');
  context.originalPageAnalyze=pageAnalyze;run('analyze=originalPageAnalyze');
  await get('btnAnalyze').click();
  assert.equal(get('bottom').classList.contains('collapsed'),false);
  assert.equal(get('problemsPane').classList.contains('hide'),false);
  assert.equal(get('btnProblems').getAttribute('aria-expanded'),'true');
  get('btnLog').click();
  assert.equal(get('logPane').classList.contains('hide'),false);
  assert.equal(get('problemsPane').classList.contains('hide'),true);
  assert.equal(get('btnLog').getAttribute('aria-expanded'),'true');
  assert.notEqual(get('bottom').style.height,'0px','opening logs discards obsolete zero-height preference');
  get('btnLog').click();assert.equal(get('bottom').classList.contains('collapsed'),true);

  // Failed and recovered runs leave readable activity after the toast disappears.
  context.failedFixWire=async url=>url.includes('/fixstatus?')
    ? {done:true,error:'fixture repair failed',log:['persistent failed-fix details']}
    : url.includes('/fix?')?{job:'f'.repeat(32)}:{jobs:[]};
  run('j=failedFixWire;');
  await pageFixHandler();
  assert.equal(run('busy'),false);
  assert.equal(get('bottom').classList.contains('collapsed'),false);
  assert.equal(get('logPane').classList.contains('hide'),false);
  assert.match(get('joblog').innerHTML,/persistent failed-fix details/);
  assert.match(get('joblog').innerHTML,/fixture repair failed/);
  const cloudRequests=[];
  context.cloudFixWire=async (url, options)=>{
    if (url.includes('/fix?')) cloudRequests.push(JSON.parse(options.body));
    return context.failedFixWire(url, options);
  };
  run('j=cloudFixWire');
  assert.equal(get('cloudAssist').checked,false);
  await pageFixHandler();
  assert.equal('cloud_api_key' in cloudRequests.at(-1),false);
  get('cloudAssist').checked=true; get('cloudAssist').onchange();
  assert.equal(get('cloudAssistKeyField').hidden,false);
  get('cloudAssistKey').value='fixture-temporary';
  await pageFixHandler();
  assert.equal(cloudRequests.at(-1).cloud_assist,true);
  assert.equal(cloudRequests.at(-1).cloud_api_key,'fixture-temporary');
  assert.equal(get('cloudAssist').checked,false);
  assert.equal(get('cloudAssistKey').value,'');
  context.failedHistoryWire=async()=>({done:true,error:'fixture historical failure',log:['persistent historical failure details']});
  run("j=failedHistoryWire;toggleBottomPanel('log',false);");
  await pageRestoreJob('e'.repeat(32),'check.tex');
  assert.equal(get('bottom').classList.contains('collapsed'),false);
  assert.equal(get('logPane').classList.contains('hide'),false);
  assert.match(get('joblog').innerHTML,/persistent historical failure details/);

  const compilerStatus = {
    done: true,
    log: Array.from({length: 30}, (_, index) => `later activity ${index}`),
    result: {
      compile_before: {compile_ok: false, log: "original <TeX> diagnostic"},
      compile_after: {compile_ok: false, log: "candidate compiler diagnostic"},
    },
  };
  context.compilerStatusWire = async url => url.includes('/fixstatus?') ? compilerStatus
    : url.includes('/fix?') ? {job: 'c'.repeat(32)} : {jobs: []};
  run('j=compilerStatusWire;globalThis.savedApplyResult=applyResult;applyResult=async()=>{};');
  await pageFixHandler();
  const liveJobLog = get('joblog').innerHTML;
  assert.match(liveJobLog, /修复前编译诊断.*original &lt;TeX&gt; diagnostic/);
  assert.match(liveJobLog, /修复后编译诊断.*candidate compiler diagnostic/);
  await pageRestoreJob('c'.repeat(32),'check.tex');
  assert.equal(get('joblog').innerHTML, liveJobLog);
  run('applyResult=savedApplyResult;');

  // Floating Agent review traps keyboard focus and restores the invoking control.
  context.window.innerWidth=900;
  get('btnAgent').focus();get('btnAgent').click();
  assert.equal(get('rightpanel').getAttribute('role'),'dialog');
  assert.equal(get('rightpanel').getAttribute('aria-modal'),'true');
  assert.equal(get('inspectorBackdrop').classList.contains('hide'),false);
  assert.equal(context.document.activeElement,get('btnInspectorClose'));
  const agentFocusable=run("workspaceFocusable($('rightpanel'))");
  assert.equal(agentFocusable[0],get('btnInspectorClose'));
  assert.equal(agentFocusable.at(-1),get('btnRefreshJobs'));
  agentFocusable.at(-1).focus();assert.equal(pressKey('Tab').defaultPrevented,true);
  assert.equal(context.document.activeElement,agentFocusable[0]);
  assert.equal(pressKey('Tab',{shiftKey:true}).defaultPrevented,true);
  assert.equal(context.document.activeElement,agentFocusable.at(-1));
  pressKey('Escape');
  assert.equal(get('rightpanel').classList.contains('closed'),true);
  assert.equal(get('inspectorBackdrop').classList.contains('hide'),true);
  assert.equal(context.document.activeElement,get('btnAgent'));
  get('activityAgent').focus();get('activityAgent').click();get('inspectorBackdrop').click();
  assert.equal(context.document.activeElement,get('activityAgent'),'backdrop returns to the actual activity trigger');

  // A mobile navigator can be dismissed without leaving a modal overlay over search.
  context.window.innerWidth=640;
  run('toggleNavigator(false,null,false)');
  get('activityDocuments').focus();get('activityDocuments').click();
  assert.equal(get('sidebar').getAttribute('role'),'dialog');
  assert.equal(get('navigatorBackdrop').classList.contains('hide'),false);
  const navFocusable=run("workspaceFocusable($('sidebar'))");
  navFocusable.at(-1).focus();pressKey('Tab');assert.equal(context.document.activeElement,navFocusable[0]);
  pressKey('Escape');
  assert.equal(get('sidebar').classList.contains('collapsed'),true);
  assert.equal(context.document.activeElement,get('activityDocuments'));
  get('activityDocuments').click();get('navigatorBackdrop').click();
  assert.equal(get('sidebar').classList.contains('collapsed'),true);
  assert.equal(context.document.activeElement,get('activityDocuments'));
  get('activityDocuments').click();get('activitySearch').click();
  assert.equal(get('navigatorBackdrop').classList.contains('hide'),true,'search never leaves a modal navigator above the Monaco find widget');
  assert.equal(get('sidebar').classList.contains('collapsed'),true);
  assert.equal(context.testEditor.lastAction,'actions.find');
  assert.equal(context.document.activeElement,get('editor'));

  // Mobile preview collapse removes its 340px baseline from the actual cascade.
  if(get('previewPane').classList.contains('collapsed'))get('btnTogglePreview').click();
  assert.equal(get('btnTogglePreview').getAttribute('aria-pressed'),'true');
  assert.equal(cssAt(get('previewPane'),640)['min-height'],'340px');
  get('btnTogglePreview').click();
  assert.equal(get('previewPane').classList.contains('collapsed'),true);
  const collapsedMobile=cssAt(get('previewPane'),640);
  assert.equal(collapsedMobile.display,'none','collapsed mobile preview cannot leave a blank layout item');
  assert.equal(collapsedMobile['min-height'],'0');
  assert.equal(collapsedMobile.height,'0');
  assert.equal(get('btnTogglePreview').getAttribute('aria-pressed'),'false');
  get('btnTogglePreview').click();
  assert.equal(get('previewPane').classList.contains('collapsed'),false);
  assert.equal(get('btnTogglePreview').getAttribute('aria-pressed'),'true');

  // Problem links dismiss floating review/navigation and focus the requested source line.
  get('activityAgent').click();
  context.testEditor.focused=false;
  run("renderProblems([{type:'formula',status:'NEEDS_HUMAN',line:3,latex:'x_+',reason:'Missing <index>'}])");
  assert.match(get('problems').innerHTML,/<button[^>]*data-problem-line="3"/);
  assert.match(get('problems').innerHTML,/Missing &lt;index&gt;/);
  const openProblem=()=>get('problems').listeners.get('click')({target:{
    closest:()=>({dataset:{problemLine:"3"}})
  }});
  openProblem();
  assert.equal(get('inspectorBackdrop').classList.contains('hide'),true);
  assert.equal(get('navigatorBackdrop').classList.contains('hide'),true);
  assert.equal(context.testEditor.position.lineNumber,3);
  assert.equal(context.testEditor.focused,true);
  assert.equal(context.document.activeElement,get('editor'));

  run("renderProblems([{type:'formula',status:'NEEDS_HUMAN',code:'parser_coverage_unsupported',reason:'保留原文'}])");
  assert.match(get('problems').innerHTML,/解析覆盖有限/);
  assert.doesNotMatch(get('problems').innerHTML,/可尝试修复/);
  run("renderProblems([{type:'structure',line:5,column:3,related:{line:4,column:5},reason:'<quote>'}])");
  assert.match(get('problems').innerHTML,/data-problem-line="5" data-problem-column="3"/);
  assert.match(get('problems').innerHTML,/data-problem-line="4" data-problem-column="5"/);
  assert.match(get('problems').innerHTML,/&lt;quote&gt;/);
  const jump = (line, column) => get('problems').listeners.get('click')({target:{
    closest:()=>({dataset:{problemLine:String(line),problemColumn:String(column)}})
  }});
  for (const [line, column] of [[5,3],[4,5]]) {
    jump(line, column);
    assert.equal(context.testEditor.position.lineNumber,line);
    assert.equal(context.testEditor.position.column,column);
  }
  context.testEditor.setValue('changed after inspection');
  const stalePosition=context.testEditor.position;
  jump(5,3);
  assert.equal(context.testEditor.position,stalePosition,'stale pair positions must not navigate');

  // Export menus dismiss on action, Escape and outside clicks; disabled PDF is inert.
  context.window.innerWidth=1440;
  context.testEditor.setValue('source for menu export');
  run("showCenter('edit');curName='menu.tex';invalidatePreview();toggleBottomPanel('log',false);");
  let menuDownload=null,menuFetches=0;
  context.captureMenuDownload=(name,blob)=>{menuDownload={name,blob};};run('download=captureMenuDownload');
  context.fetch=async()=>{menuFetches++;throw new Error('disabled PDF initiated a request');};
  get('btnExportMenu').focus();get('btnExportMenu').click();
  assert.equal(get('exportMenu').classList.contains('hide'),false);
  assert.equal(get('btnExportMenu').getAttribute('aria-expanded'),'true');
  assert.equal(context.document.activeElement,get('btnExport'));
  assert.equal(get('btnPdf').disabled,true);get('btnPdf').click();
  assert.equal(menuFetches,0);assert.equal(menuDownload,null);
  pressKey('ArrowDown');assert.equal(context.document.activeElement,get('btnExport'),'menu navigation skips disabled PDF');
  pressKey('Escape');
  assert.equal(get('exportMenu').classList.contains('hide'),true);
  assert.equal(context.document.activeElement,get('btnExportMenu'));
  get('btnExportMenu').click();get('btnCompile').focus();
  documentListeners.get('click')({target:get('btnCompile')});
  assert.equal(get('exportMenu').classList.contains('hide'),true);
  assert.equal(context.document.activeElement,get('btnCompile'),'outside dismissal preserves the newly clicked focus');
  get('btnExportMenu').focus();get('btnExportMenu').click();await get('btnExport').click();
  assert.equal(get('exportMenu').classList.contains('hide'),true);
  assert.equal(context.document.activeElement,get('btnExportMenu'));
  assert.equal(menuDownload.name,'menu.tex');assert.equal(await menuDownload.blob.text(),'source for menu export');

  // Command capability is independent of closed drawers, details and proxy menus.
  run("toggleAgentDrawer(false,null,false);closeWorkspaceMenu(false);");
  assert.equal(visible(get('btnFix')),false);
  assert.equal(run("commandEnabled(EDITOR_COMMANDS.find(command=>command.id==='document.fix'))"),true);
  assert.equal(visible(get('btnEditorSettings')),false);
  run('openCommandPalette()');get('commandInput').value='编辑器设置';get('commandInput').listeners.get('input')();
  await run('executeCommand()');assert.equal(get('editorSettingsDialog').open,true);
  get('btnEditorDone').click();
  run("setPdfAvailable(false);openCommandPalette()");get('commandInput').value='导出 PDF';get('commandInput').listeners.get('input')();
  assert.equal(run('filteredCommands.length'),1);
  assert.equal(run('commandEnabled(filteredCommands[0])'),false);
  await run('executeCommand()');assert.equal(menuFetches,0,'command palette respects unavailable PDF capability');
  run('closeCommandPalette()');

  // Visible model state has three outcomes, and draft probing never changes active status.
  context.activeConfig={base_url:'http://127.0.0.1:8080/v1',model:'MiniCPM-V-4.7-1B',local_mode:true,tools:{tectonic:true,pdftoppm:true}};
  for(const [available,state,label] of [[null,'unchecked','未检查'],[true,'connected','已连接'],[false,'disconnected','未连接']]) {
    context.connectionState=available;run('displayConfig({...activeConfig,model_available:connectionState})');
    assert.equal(get('modelIndicator').dataset.state,state);
    assert.match(get('modelConnectionStatus').textContent,new RegExp(label));
    assert.equal(visible(get('modelConnectionStatus')),true,'connection status is readable without assistive-only text');
    const background=cssAt(get('modelIndicator'),1440).background;
    if(state==='connected')assert.equal(background,'var(--success)');
    else if(state==='disconnected')assert.equal(background,'var(--warning)');
    else assert.notEqual(background,'var(--success)','unchecked connection never presents a success color');
  }
  run('displayConfig({...activeConfig,model_available:true})');
  const activeLabel=get('sb-model').textContent;
  get('modelBaseUrl').value='http://127.0.0.1:9000/v1';get('modelName').value='unrelated-draft-model';
  context.unrelatedProbeWire=async()=>({model_available:false,message:'draft service unavailable'});run('j=unrelatedProbeWire');
  await get('btnTestModel').onclick();
  assert.equal(get('sb-model').textContent,activeLabel);
  assert.equal(get('modelIndicator').dataset.state,'connected','a failed draft probe does not downgrade a different active model');
  assert.match(get('modelConnectionStatus').textContent,/已连接/);
  assert.equal(run('studioConfig.model'),'MiniCPM-V-4.7-1B');

  let finishConfigRead;
  context.delayedConfigWire=()=>new Promise(resolve=>{finishConfigRead=resolve;});
  run('j=delayedConfigWire;openModelSettings()');
  get('modelBaseUrl').value='http://127.0.0.1:11434/v1';
  get('modelBaseUrl').listeners.get('input')();
  get('modelName').value='minicpm-ocr:latest';
  get('modelName').listeners.get('input')();
  finishConfigRead(context.activeConfig);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(get('modelBaseUrl').value,'http://127.0.0.1:11434/v1','slow config reads preserve the edited address');
  assert.equal(get('modelName').value,'minicpm-ocr:latest','slow config reads preserve the edited model');

  const olderRead=run('loadConfig()');
  let savedModelSettings;
  context.saveModelWire=async(url,options)=>{
    assert.match(url,/\/settings\?/);
    savedModelSettings=JSON.parse(options.body);
    return {...context.activeConfig,...savedModelSettings};
  };
  run('j=saveModelWire');
  await get('btnSettingsSave').onclick();
  finishConfigRead(context.activeConfig);
  await olderRead;
  assert.equal(savedModelSettings.model,'minicpm-ocr:latest');
  assert.equal(run('studioConfig.model'),'minicpm-ocr:latest','pre-save reads cannot replace the confirmed settings');
  for(const node of domNodes)assert.doesNotMatch(node.textContent+node.innerHTML,/PRIVATE-(?:HOST|PLATFORM)-SENTINEL/);

  assert.match(html, /<script src="\/static\/monaco\/0\.52\.2\/min\/vs\/loader\.js"><\/script>/);
  assert.equal(loaderConfig.paths.vs, '/static/monaco/0.52.2/min/vs');
  assert.doesNotMatch(script, /MonacoEnvironment|getWorkerUrl|cdn\.jsdelivr/);
  assert.match(html, /<link rel="stylesheet" href="\/static\/editor\/studio\.css">/);
  assert.match(stylesheet, /\.hide\s*\{\s*display:\s*none\s*!important;/);
  assert.match(stylesheet, /#previewPane\.collapsed\s*\{[^}]*padding:\s*0\s*!important;/);

  // Issue #65: token URL-encoding, safe candidate preview DOM, formulaAtSelection, and index.html escaping.
  assert.doesNotMatch(script, /[?&]token=\$\{T\}/, 'studio.html must never interpolate unencoded ${T} in query strings');
  assert.doesNotMatch(script, /\$\("preview"\)\.innerHTML\s*=\s*`<img/, 'candidate preview must not assign raw <img> HTML');
  context.window.innerWidth=1440;
  context.testEditor.setValue('preview token check');
  run("curName='tok.tex';showCenter('edit');");
  const candidateWithPng = {
    requires_review: true,
    fixed_content: 'preview token candidate',
    original_sha256: hash('preview token check'),
    candidate_sha256: hash('preview token candidate'),
    problems_after: [],
    compile_before: { ok: true },
    compile_after: { ok: true, png: '/api/studio/preview/tok.tex/after-1?page=1', pages: ['/api/studio/preview/tok.tex/after-1?page=1'] },
  };
  context.candidateWithPng = candidateWithPng;
  await run('applyResult(candidateWithPng)');
  assert.equal(get('preview').children.length, 1, 'candidate preview mounts one IMG child via replaceChildren');
  assert.equal(get('preview').children[0].tagName, 'IMG');
  assert.equal(get('preview').children[0].alt, '修复候选 PDF 预览');
  assert.match(get('preview').children[0].src, /^\/api\/studio\/preview\/tok\.tex\/after-1\?page=1&token=/);

  // scheduleManagedModelRefresh continues polling in background when job.action === 'start'
  // even after settingsDialog is closed, so loadConfig(true) updates #localBadge on startup completion.
  {
    const scheduled = [];
    const origSetTimeout = context.setTimeout;
    const origJ = run('j');
    try {
      context.setTimeout = (fn, ms) => { scheduled.push({ fn, ms }); return scheduled.length; };
      get('settingsDialog').open = false;
      run(`modelDraftEdited = false; studioConfig = { local_mode: true, base_url: 'http://127.0.0.1:18147/v1', model: 'old-model' };`);
      run(`managedModelStatus = {
        runtime_available: true, active: null,
        job: { profile: '1b', action: 'start', state: 'running', bytes: 0, total: 1 },
        profiles: [{ id: '1b', name: '1B', model: 'minicpm-v4.7-1b-q4_k_m', size: 1000, downloaded: true }]
      };`);
      run('scheduleManagedModelRefresh()');
      assert.equal(scheduled.length, 1, 'start job must continue polling even when settingsDialog is closed');
      let probedAfterStart = false;
      context.managedWire = async (url) => {
        if (String(url).startsWith('/api/studio/models')) {
          return {
            runtime_available: true,
            active: { base_url: 'http://127.0.0.1:43210/v1', model: 'minicpm-v4.7-1b-q4_k_m' },
            job: { profile: '1b', action: 'start', state: 'done', bytes: 1, total: 1 },
            profiles: [{ id: '1b', name: '1B', model: 'minicpm-v4.7-1b-q4_k_m', size: 1000, downloaded: true }],
          };
        }
        if (String(url).includes('/api/studio/config') && String(url).includes('probe=true')) {
          probedAfterStart = true;
          return {
            local_mode: true, offline: true, model_available: true,
            base_url: 'http://127.0.0.1:43210/v1', model: 'minicpm-v4.7-1b-q4_k_m',
            tools: { tectonic: true, pdftoppm: true, pdfinfo: true },
          };
        }
        return {};
      };
      run('j = managedWire');
      scheduled.shift().fn();
      for (let i = 0; i < 6; i++) await Promise.resolve();
      assert.equal(probedAfterStart, true, 'completing background start job must trigger loadConfig(true)');
      assert.equal(get('localBadge').textContent, '本地模型已连接');
      assert.equal(get('modelName').value, 'minicpm-v4.7-1b-q4_k_m');

      // By contrast, a download job does not need background polling when settingsDialog is closed.
      scheduled.length = 0;
      run(`managedModelStatus.job = { profile: '1b', action: 'download', state: 'running', bytes: 0, total: 1 };`);
      run('scheduleManagedModelRefresh()');
      assert.equal(scheduled.length, 0, 'download job stops UI polling while settingsDialog is closed');
    } finally {
      context.setTimeout = origSetTimeout;
      context.origJ = origJ;
      run('j = origJ');
    }
  }

  // formulaAtSelection skips $$...$$ display math, comments/\verb, and handles TeX \\ before $.
  for (const [doc, target, shouldRejectAt] of [
    ['$$a=1$$ and $x+y$', 'x+y', 'a=1'],
    ['row \\\\$x+y$', 'x+y', null],
    ['% $ignored$\n\\verb|$also_ignored$| and $x+y$', 'x+y', 'also_ignored'],
  ]) {
    context.testEditor.setValue(doc);
    if (shouldRejectAt) {
      context.testEditor.cursor = doc.indexOf(shouldRejectAt);
      context.testEditor.position = null;
      context.testEditor.selection = null;
      assert.throws(() => run('formulaAtSelection({content: editor.getValue()})'), /行内公式/);
    }
    context.testEditor.cursor = doc.indexOf(target);
    context.testEditor.position = null;
    context.testEditor.selection = null;
    const picked = run('formulaAtSelection({content: editor.getValue()})');
    assert.equal(picked.original, target, `formulaAtSelection on ${JSON.stringify(doc)}`);
    const points = Array.from(doc);
    assert.equal(points.slice(picked.range.start, picked.range.end).join(''), target);
  }

  // index.html esc() escapes quotes and render() sanitizes chip status class.
  const indexHtml = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const indexScript = indexHtml.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
  const indexEl = () => ({ classList: classes(''), style: {}, textContent: '', innerHTML: '', scrollIntoView() {} });
  const indexNodes = new Map([
    ['studioLink', indexEl()], ['environment', indexEl()], ['models', indexEl()],
    ['reportCard', indexEl()], ['repairCard', indexEl()], ['log', indexEl()],
    ['status', indexEl()], ['bar', indexEl()], ['docs', indexEl()],
    ['repairs', indexEl()], ['report', indexEl()],
  ]);
  const indexCtx = vm.createContext({
    URLSearchParams, location: { search: '?token=a%26b' },
    document: { getElementById: id => indexNodes.get(id) || indexEl(), createElement: () => indexEl() },
    window: {}, fetch: async () => ({ ok: true, json: async () => ({ running: false, docs: {} }), text: async () => '' }),
    setInterval() {},
    ...Object.fromEntries(indexNodes),
  });
  vm.runInContext(indexScript, indexCtx);
  assert.equal(vm.runInContext(`esc('a"b\\'c<>&')`, indexCtx), 'a&quot;b&#39;c&lt;&gt;&amp;');
  indexCtx.maliciousStatus = {
    running: false, report_ready: false, log_tail: [],
    docs: { 'doc.tex': { nodes: { 'n1': { status: 'OK" onmouseover="alert(1)' } } } },
  };
  vm.runInContext('render(maliciousStatus)', indexCtx);
  assert.match(indexNodes.get('docs').innerHTML, /<span class="chip">n1 OK&quot; onmouseover=&quot;alert\(1\)<\/span>/);
  // Issue #81 & #54: deferred blob revoke, pywebview native save_file export, edit-state sync, and native history bridge.
  {
    const origSetTimeout = context.setTimeout;
    const origCreateObjectURL = context.URL.createObjectURL;
    const origRevokeObjectURL = context.URL.revokeObjectURL;
    const origDownload = run('download');
    const origBrowserDownload = run('browserDownload');
    const timers = [];
    const revoked = [];
    try {
      context.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
      context.URL.createObjectURL = () => 'blob:http://127.0.0.1/export-test';
      context.URL.revokeObjectURL = url => revoked.push(url);
      run('download = browserDownload');
      run(`browserDownload('notes.tex', new Blob(['x^2'], { type: 'text/plain' }))`);
      assert.equal(revoked.length, 0, 'browser download must not revoke blob URL synchronously before async readers');
      assert.ok(timers.some(t => t.ms >= 10000), 'blob URL revocation must be deferred');
      timers.forEach(t => t.fn());
      assert.deepEqual(revoked, ['blob:http://127.0.0.1/export-test']);
      context.setTimeout = origSetTimeout;

      // Desktop pywebview bridge path for export and edit-state sync.
      const savedCalls = [];
      const editStates = [];
      context.window.pywebview = {
        api: {
          save_file: async (name, b64) => {
            savedCalls.push({ name, text: Buffer.from(b64, 'base64').toString('utf8') });
            return { saved: true, cancelled: false, name };
          },
          set_edit_state: (dirty, canUndo, canRedo, nativeEditable) => {
            editStates.push({ dirty, canUndo, canRedo, nativeEditable });
            return { ok: true };
          },
        },
      };
      context.btoa = str => Buffer.from(str, 'binary').toString('base64');
      context._pageDownload = pageDownload;
      await run(`_pageDownload('paper.tex', new Blob(['\\\\section{A}'], { type: 'text/plain' }))`);
      delete context._pageDownload;
      assert.equal(savedCalls.length, 1);
      assert.equal(savedCalls[0].name, 'paper.tex');
      assert.equal(savedCalls[0].text, '\\section{A}');

      // Native Edit -> Undo / Redo routes to Monaco when editing, execCommand for regular inputs, and ignores open dialogs.
      const hm = context.testEditor.model;
      context.testEditor.setValue('v0');
      run("curName='hist.tex';savedContent='v0';showCenter('edit');lastDesktopEditState=null;syncDesktopEditState(true);");
      assert.equal(editStates.at(-1).dirty, false);
      assert.equal(editStates.at(-1).canUndo, false);
      hm.pushEditOperations([], [{ range: hm.getFullModelRange(), text: 'v1' }]);
      run('updateSaveState()');
      assert.equal(editStates.at(-1).dirty, true);
      assert.equal(editStates.at(-1).canUndo, true);
      context.document.activeElement = get('editor');
      assert.equal(run("window.TeXadaStudioHistory('undo')"), true);
      assert.equal(context.testEditor.getValue(), 'v0');
      assert.equal(run("window.TeXadaStudioHistory('redo')"), true);
      assert.equal(context.testEditor.getValue(), 'v1');

      // Regular <input> routes to document.execCommand and never undoes the main document.
      const execCalls = [];
      context.document.execCommand = cmd => { execCalls.push(cmd); return true; };
      context.document.activeElement = get('fileFilter');
      assert.equal(run("window.TeXadaStudioHistory('undo')"), true);
      assert.deepEqual(execCalls, ['undo']);
      assert.equal(context.testEditor.getValue(), 'v1');

      // Open modal dialog blocks Monaco undo when focus is not in an input.
      context.document.activeElement = get('btnHistoryClose');
      get('historyDialog').open = true;
      assert.equal(run("window.TeXadaStudioHistory('undo')"), false);
      assert.equal(context.testEditor.getValue(), 'v1');
      get('historyDialog').open = false;
      context.document.activeElement = get('editor');
      delete context.document.execCommand;
    } finally {
      delete context.window.pywebview;
      context.setTimeout = origSetTimeout;
      context.URL.createObjectURL = origCreateObjectURL;
      context.URL.revokeObjectURL = origRevokeObjectURL;
      context._restoreDownload = origDownload;
      run('download = _restoreDownload');
      delete context._restoreDownload;
    }
  }

  // Issue #83: cleanup problem label, compile_ok candidate status/report/failure handling, managed model sync, and index.html repaired diff.
  {
    run("renderProblems([{type:'formula',status:'RETRY',line:2,latex:'x+'},{type:'cleanup',status:'RETRY',line:4,reason:'zero_width_noise'},{type:'table_total',status:'RETRY',line:9,reason:'sum mismatch'}])");
    const probHtml = get('problems').innerHTML;
    assert.match(probHtml, /class="prob f"[^>]*>[\s\S]*公式 · L2/);
    assert.match(probHtml, /class="prob c"[^>]*>[\s\S]*文档清洗 · L4/);
    assert.match(probHtml, /class="prob t"[^>]*>[\s\S]*表格合计 · L9/);
    assert.doesNotMatch(probHtml, /表格合计 · L4/);

    context.testEditor.setValue('orig line 1\norig line 2\n');
    run("curName='diag.tex';showCenter('edit');");
    context.pdfOnlyCandidate = {
      requires_review: true,
      fixed_content: 'fixed line 1\nfixed line 2\n',
      original_sha256: hash('orig line 1\norig line 2\n'),
      candidate_sha256: hash('fixed line 1\nfixed line 2\n'),
      problems_after: [],
      compile_before: { status: 'NOT_CHECKED', ok: false },
      compile_after: { ok: false, compile_ok: true, preview_ok: false, png: null, pdf: '/api/studio/pdf/diag.tex/after-pdf', tag: 'after-pdf', log: 'pdftoppm missing' },
    };
    await run('applyResult(pdfOnlyCandidate)');
    assert.match(get('compile').innerHTML, /color:var\(--dim\)">未检查/);
    assert.match(get('compile').innerHTML, /修复后编译.*color:var\(--ok\)">✓ 通过/);
    assert.equal(get('btnPdf').disabled, false, 'PDF-only compile_ok candidate must enable PDF export');
    let reportCaptured = null;
    const savedDownload = run('download');
    context.captureReport = (name, blob) => { reportCaptured = { name, blob }; };
    run('download = captureReport; $("btnReport").onclick();');
    context._savedDownload = savedDownload;
    run('download = _savedDownload;');
    delete context._savedDownload;
    const reportText = await reportCaptured.blob.text();
    assert.match(reportText, /候选编译：通过/);

    context.failedCandidate = {
      requires_review: true,
      fixed_content: 'bad fixed line 1\nbad fixed line 2\n',
      original_sha256: hash('orig line 1\norig line 2\n'),
      candidate_sha256: hash('bad fixed line 1\nbad fixed line 2\n'),
      problems_after: [],
      compile_before: { ok: true, compile_ok: true },
      compile_after: { ok: false, compile_ok: false, png: null, log: 'error: C:\\work\\main.tex:2: Undefined control sequence.' },
    };
    await run('applyResult(failedCandidate)');
    assert.match(get('compile').innerHTML, /修复后编译.*color:var\(--err\)">✗ 失败/);
    assert.match(get('pvStatus').textContent, /Undefined control sequence/);
    assert.match(get('pvLog').textContent, /Undefined control sequence/);
    assert.equal(get('btnPdf').disabled, true);
    assert.match(get('preview').textContent, /候选编译未通过/);

    // Managed model selector syncs to active/running 35b profile on open.
    const prevJ = run('j');
    try {
      get('managedModel').value = '1b';
      context.models35bWire = async (url) => {
        if (String(url).startsWith('/api/studio/models')) {
          return {
            runtime_available: true,
            active: { base_url: 'http://127.0.0.1:18081/v1', model: 'minicpm-v4.7-35b-a3b-q4' },
            job: { profile: '35b', action: 'download', state: 'done', bytes: 1, total: 1 },
            profiles: [
              { id: '1b', name: '1B', model: 'minicpm-v4.7-1b-q4_k_m', size: 1e9, downloaded: false },
              { id: '35b', name: '35B', model: 'minicpm-v4.7-35b-a3b-q4', size: 22e9, downloaded: true },
            ],
          };
        }
        return { local_mode: true, model: 'minicpm-v4.7-35b-a3b-q4', base_url: 'http://127.0.0.1:18081/v1', tools: {} };
      };
      run('j = models35bWire; managedModelUserSelected = false;');
      await run('refreshManagedModels()');
      assert.equal(get('managedModel').value, '35b', 'active 35b profile must be selected automatically');
      assert.match(get('managedModelHint').textContent, /SHA-256 校验通过/);
    } finally {
      context._prevJ = prevJ;
      run('j = _prevJ');
      delete context._prevJ;
    }

    // index.html repaired pane renders the repaired formula `b`, not the original `a`.
    indexCtx.repairedStatus = {
      running: false, report_ready: false, log_tail: [],
      docs: { 'd.tex': { nodes: { 'f1': { node_id: 'f1', status: 'OK', repaired: true, original: 'x+1', latex: 'x+2', provider: 'test', attempts: 1 } } } },
    };
    vm.runInContext('render(repairedStatus)', indexCtx);
    const repairsHtml = indexNodes.get('repairs').innerHTML;
    assert.match(repairsHtml, /<span class="del">1<\/span>/);
    assert.match(repairsHtml, /<span class="add">2<\/span>/);

    // applyResult surfaces model_warning / planner.aborted directly in reviewHint (both unchanged & diff).
    const warnSource = { name: 'warn.tex', content: '$x^{a+1 + y$', sha256: hash('$x^{a+1 + y$') };
    context.testEditor.setValue(warnSource.content);
    run('curName = "warn.tex"; showCenter("edit");');
    context.warnUnchangedRes = {
      requires_review: true,
      fixed_content: warnSource.content,
      original_sha256: warnSource.sha256,
      candidate_sha256: warnSource.sha256,
      edits: [],
      compile_before: { ok: true, compile_ok: true, status: 'OK' },
      compile_after: { ok: true, compile_ok: true, status: 'OK' },
      problems_after: [{ id: 'f-1', type: 'formula', line: 1, status: 'RETRY', reason: 'unclosed' }],
      model_warning: '模型服务不可用：服务已连接，但未找到配置的模型。；本次仅执行确定性修复，其余请人工审阅',
    };
    await run('applyResult(warnUnchangedRes)');
    assert.match(get('reviewHint').textContent, /模型服务不可用：服务已连接，但未找到配置的模型/);

    const warnFixed = '$x^{a+1} + y$';
    context.warnDiffRes = {
      requires_review: true,
      fixed_content: warnFixed,
      original_sha256: warnSource.sha256,
      candidate_sha256: hash(warnFixed),
      edits: [{ line: 1, before: 'x^{a+1 + y', after: 'x^{a+1} + y', skill: 'doc-formula-verify' }],
      compile_before: { ok: false, compile_ok: false, status: 'FAIL' },
      compile_after: { ok: true, compile_ok: true, status: 'OK' },
      problems_after: [],
      planner: { aborted: 'HTTP 503: overloaded', nodes: [] },
    };
    await run('applyResult(warnDiffRes)');
    assert.match(get('reviewHint').textContent, /模型调用已中止：HTTP 503: overloaded/);
  }

  // CUA bug-hunt regressions: expired diff disposal, restoreJob read-only summary/report,
  // loadFile problem reset, Undo/Redo state + shortcuts, and settings save connection preservation.
  {
    const prevJ = run('j');
    const prevDownload = run('download');
    const prevAnalyze = run('analyze');
    try {
      // 1. Source edit after candidate generation disposes expired diff and returns to edit view.
      let onModelChange = null;
      const liveEditor = editor('line 1');
      liveEditor.onDidChangeModelContent = fn => { onModelChange = fn; };
      context.liveEditor = liveEditor;
      run('editor = liveEditor; curName = "expire.tex"; savedContent = "line 1"; showCenter("edit");');
      run('editor.onDidChangeModelContent(() => { if (lastCandidateSource && !sourceMatches(lastCandidateSource)) invalidateCandidate("原文已编辑，候选已过期；请重新生成。"); if (!loadingDocument) invalidatePreview(); updateSaveState(); scheduleEditorContext(); });');
      context.expireCandidate = {
        requires_review: true,
        fixed_content: 'line 1 fixed',
        original_sha256: hash('line 1'),
        candidate_sha256: hash('line 1 fixed'),
        edits: [{ line: 1, before: 'line 1', after: 'line 1 fixed', skill: 'doc-formula-verify' }],
        compile_before: { ok: false, compile_ok: false },
        compile_after: { ok: true, compile_ok: true },
        problems_after: [],
      };
      await run('applyResult(expireCandidate)');
      assert.equal(run('diffShown'), true);
      liveEditor.setValue('line 1 edited by user');
      onModelChange();
      assert.equal(run('diffShown'), false, 'expired candidate must exit diff view');
      assert.equal(run('diffEditor'), null, 'expired candidate must dispose stale diff editor');
      assert.equal(get('btnDiff').disabled, true);
      assert.equal(get('tab-diff').getAttribute('aria-disabled'), 'true');

      // 2. restoreJob updates read-only Agent summary and report target even when source changed or already decided.
      let exportedReport = null;
      context.captureHistReport = (name, blob) => { exportedReport = { name, blob }; };
      run('download = captureHistReport');
      const histResult = {
        requires_review: true,
        fixed_content: 'historical fixed',
        original_sha256: hash('historical original'),
        candidate_sha256: hash('historical fixed'),
        model: 'minicpm-v4.7-1b-q4_k_m',
        model_calls: 2,
        elapsed_seconds: 1.5,
        skill_mode: 'on',
        scope: 'TeX 数学片段语法与简单表格合计；不验证数学结论或 OCR 忠实度',
        edits: [{ line: 3, before: '$a+$', after: '$a+1$', skill: 'doc-formula-verify' }],
        compile_before: { ok: false, compile_ok: false },
        compile_after: { ok: true, compile_ok: true },
        problems_after: [],
      };
      context.restoreMismatchWire = async (url) => {
        if (String(url).startsWith('/api/studio/fixstatus')) {
          return { done: true, name: 'past-doc.tex', log: ['[studio] done'], result: histResult };
        }
        if (String(url).startsWith('/api/studio/file?')) {
          return { content: 'modified past-doc content' };
        }
        return { files: ['past-doc.tex'], problems: [] };
      };
      context._pageRestoreJob = pageRestoreJob;
      run('j = restoreMismatchWire; savedContent = editor.getValue();');
      await run('_pageRestoreJob("abcd1234", "past-doc.tex")');
      assert.equal(get('btnAccept').disabled, true, 'mismatched historical job cannot be adopted');
      assert.equal(get('btnReport').disabled, false, 'mismatched historical job still allows exporting its audit report');
      assert.match(get('reviewHint').textContent, /当前原文与历史任务不同/);
      get('btnReport').onclick();
      assert.equal(exportedReport.name, 'past-doc.audit.md');
      assert.match(await exportedReport.blob.text(), /文档：past-doc\.tex[\s\S]*minicpm-v4\.7-1b-q4_k_m/);

      // 3. loadFile resets stale problem count/items immediately before async analyze completes.
      run('renderProblems([{type:"formula",status:"RETRY",line:2,latex:"x+"}])');
      assert.equal(String(get('probCount').textContent), '1');
      let finishSwitchFile;
      context.pendingSwitchWire = () => new Promise(resolve => { finishSwitchFile = resolve; });
      run('j = pendingSwitchWire; analyze = async () => {}; compilePreview = async () => {}; loadFiles = async () => {}; savedContent = editor.getValue();');
      const switchPromise = run('loadFile("fresh.tex", true)');
      assert.equal(String(get('probCount').textContent), '0', 'switching files immediately clears previous document problem count');
      assert.equal(run('problemsSource'), null);
      finishSwitchFile({ content: 'clean fresh doc' });
      await switchPromise;

      // 4. Adopting a candidate focuses editor, and Undo/Redo (including ⌘Z / ⌘⇧Z outside .inputarea) re-syncs analyze & reviewHint.
      let analyzeRuns = 0;
      context.countingAnalyze = async () => { analyzeRuns++; };
      context.decisionWire = async () => ({
        job_id: 'eeeeeeeeeeeeeeee',
        decision: 'accept',
        original_sha256: hash('before adopt'),
        candidate_sha256: hash('after adopt'),
      });
      liveEditor.setValue('before adopt');
      run('j = decisionWire; analyze = countingAnalyze; curName = "undo-sync.tex"; savedContent = "before adopt";');
      context.adoptSyncResult = {
        job_id: 'eeeeeeeeeeeeeeee',
        requires_review: true,
        fixed_content: 'after adopt',
        original_sha256: hash('before adopt'),
        candidate_sha256: hash('after adopt'),
        edits: [{ line: 1, before: 'before adopt', after: 'after adopt', skill: 'latex-cleanup' }],
        compile_before: { ok: false, compile_ok: false },
        compile_after: { ok: true, compile_ok: true },
        problems_after: [],
      };
      await run('applyResult(adoptSyncResult)');
      analyzeRuns = 0;
      liveEditor.focused = false;
      await get('btnAccept').onclick();
      assert.equal(liveEditor.focused, true, 'accepting candidate focuses editor');
      assert.equal(analyzeRuns, 1);
      context.document.activeElement = get('btnAgent');
      let prevented = false;
      documentListeners.get('keydown')({ key: 'z', metaKey: true, shiftKey: false, preventDefault() { prevented = true; } });
      assert.equal(prevented, true, '⌘Z outside inputarea triggers document undo');
      assert.equal(liveEditor.getValue(), 'before adopt');
      assert.equal(analyzeRuns, 2, 'undo re-runs analyze to keep problem count synchronized');
      assert.match(get('reviewHint').textContent, /已撤销候选采用/);
      prevented = false;
      documentListeners.get('keydown')({ key: 'Z', metaKey: true, shiftKey: true, preventDefault() { prevented = true; } });
      assert.equal(prevented, true, '⌘⇧Z outside inputarea triggers document redo');
      assert.equal(liveEditor.getValue(), 'after adopt');
      assert.equal(analyzeRuns, 3, 'redo re-runs analyze to keep problem count synchronized');
      assert.match(get('reviewHint').textContent, /已采用候选到编辑器/);

      // 5. Probing a draft then clicking Save Settings preserves verified 已连接 status.
      run('displayConfig({base_url:"http://127.0.0.1:8080/v1",model:"MiniCPM-V-4.7-1B",local_mode:true,model_available:null,tools:{}})');
      get('modelBaseUrl').value = 'http://127.0.0.1:53058/v1';
      get('modelName').value = 'minicpm-v4.7-1b-q4_k_m';
      context.probeSaveWire = async (url, options) => {
        if (String(url).includes('/probe?')) return { model_available: true };
        if (String(url).includes('/settings?')) {
          const body = JSON.parse(options.body);
          return { ...body, local_mode: true, model_available: null, tools: {} };
        }
        return { local_mode: true, model_available: null, tools: {} };
      };
      run('j = probeSaveWire');
      await get('btnTestModel').onclick();
      await get('btnSettingsSave').onclick();
      assert.equal(get('modelIndicator').dataset.state, 'connected', 'saving a verified draft keeps 已连接 status');
      assert.match(get('modelConnectionStatus').textContent, /已连接/);

      // 6. Round-2 CUA polish: loadFile resets scrollTop & cursor, #btnRefreshJobs is not 100% width,
      // Command Palette Enter swallows trailing keyup and openOutline focuses first section item.
      let scrolledTo = null;
      liveEditor.setScrollTop = top => { scrolledTo = top; };
      liveEditor.setPosition({ lineNumber: 18, column: 4 });
      context.scrollResetWire = async () => ({ content: '\\section{一}\n正文\n\\section{二}\n内容\n' });
      run('j = scrollResetWire; analyze = async () => {}; compilePreview = async () => {}; loadFiles = async () => {}; savedContent = editor.getValue();');
      await run('loadFile("scroll-reset.tex", true)');
      assert.equal(scrolledTo, 0, 'loadFile resets Monaco scrollTop to 0');
      assert.equal(liveEditor.getPosition().lineNumber, 1, 'loadFile resets cursor line to 1');
      assert.equal(liveEditor.getPosition().column, 1, 'loadFile resets cursor column to 1');

      assert.doesNotMatch(stylesheet, /\.panel\s+\.light-button\s*\{[^}]*width\s*:\s*100%/, 'nested .light-button inside h4 must not inherit width:100%');
      assert.match(html, /stickyScroll\s*:\s*\{\s*enabled\s*:\s*false\s*\}/, 'Monaco stickyScroll disabled to avoid overlapping short LaTeX documents');

      run('openCommandPalette()');
      get('commandInput').value = '转到章节';
      get('commandInput').listeners.get('input')();
      let enterUpPrevented = false;
      documentListeners.get('keydown')({ key: 'Enter', preventDefault() {}, stopPropagation() {} });
      assert.equal(get('outlineDialog').open, true, 'Enter in Command Palette opens outlineDialog');
      let syntheticClickPrevented = false;
      documentListeners.get('click')?.({ detail: 0, target: get('outlineDialog'), preventDefault() { syntheticClickPrevented = true; }, stopPropagation() {} });
      assert.equal(syntheticClickPrevented, true, 'synthetic Enter-keyup click (detail===0) on newly focused dialog button is swallowed');
      documentListeners.get('keyup')?.({ key: 'Enter', preventDefault() { enterUpPrevented = true; }, stopPropagation() {} });
      assert.equal(enterUpPrevented, true, 'trailing Enter keyup after Command Palette execution is swallowed');
      assert.equal(get('outlineDialog').open, true, 'outlineDialog stays open after trailing Enter keyup');
      let arrowDownPrevented = false;
      get('outlineDialog').listeners.get('keydown')?.({ key: 'ArrowDown', preventDefault() { arrowDownPrevented = true; } });
      assert.equal(arrowDownPrevented, true, 'ArrowDown cycles focus between section buttons inside outlineDialog');
      run('closeDialog("outlineDialog")');
    } finally {
      delete context._pageRestoreJob;
      context._prevJ = prevJ;
      context._prevDownload = prevDownload;
      context._prevAnalyze = prevAnalyze;
      run('editor = testEditor; j = _prevJ; download = _prevDownload; analyze = _prevAnalyze;');
      delete context._prevJ;
      delete context._prevDownload;
      delete context._prevAnalyze;
    }
  }

  console.log('PASS: pinned local Monaco; all prior review/race/source/PDF guards; OCR request/review lifecycle, cancellation, stale results and retry; outline/preferences/statistics/cache; closed-by-default Agent/problems/log; activity actions; automatic candidate review; explicit/background checks; durable failure/history logs; mobile drawer/navigation Tab/Escape/backdrop/problem focus; mobile search reachability; collapsed mobile preview CSS cascade; export menu dismissal/disabled capability; commands behind closed panels; visible three-state model status and isolated draft probing; no device identifiers; brand assets and critical CSS.');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => clearTimeout(testWatchdog));
