(() => {
  'use strict';
  const params = new URLSearchParams(location.search);
  if (self !== top || params.has('personalMobile') || params.has('standaloneMetrics')) return;
  const desktop = matchMedia('(min-width:901px)');
  const enabled = () => desktop.matches && window.interviewAdminAuthorized;
  const nav = document.querySelector('#nav [data-page="Interview Sheet"]');
  const host = document.querySelector('.sheet-preview-host');
  const frame = host.querySelector('iframe');
  const active = () => host.parentElement.classList.contains('sheet-mode');
  const el = (tag, text = '', cls = '') => {
    const node = document.createElement(tag);
    node.textContent = text;
    node.className = cls;
    return node;
  };
  function button(label, click, cls = '') {
    const b = el('button', label, cls);
    b.type = 'button';
    b.onclick = click;
    return b;
  }
  const sub = el('div','','desk-sub');
  const bar = el('div','','desk-bar');
  const list = el('div','','desk-list');
  host.prepend(bar,list);
  let view = 'current', id = null, queue = null, lastRows, loading = false, failed = false;
  let navKey = '', pageKey = '', query = '', shop = '', busy = false;
  const drafts = new Map();
  const rows = () => sheetDataState.rows || [];
  const interviews = () => liveInterviewLists.rows || [];
  const same = (a,b) => String(a) === String(b);
  const linked = row => row.linkedInterviewId && interviews().find(r=>same(r.interviewId,row.linkedInterviewId));
  const final = ['採用','不採用','辞退','在籍','入店'];
  const status = row => {
    const result = linked(row)?.status;
    return result === '辞退' || (row.status === '面接前' && final.includes(result)) ? result : row.status;
  };
  const hired = row => ['採用','在籍','入店'].includes(status(row));
  const group = row => status(row)==='面接前' ? 'current' :
    hired(row) && queue?.has(row.id) ? 'waiting' : 'past';
  const store = row => row.hire_shop || row.shop || linked(row)?.shop || '';
  const name = row => row.name || '氏名未記入';
  const date = value => value ? new Date(value).toLocaleString('ja-JP',{
    timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'
  }) : '—';
  async function rpc(action, data={}) {
    if (!enabled()) throw Error('管理者でログインしてください');
    const res = await window.sheetDeskRequest(action,data);
    if (res.error) throw Error(res.error.code==='P0001' ? res.error.message : '保存状態を確認し、再読み込みしてください');
    return res.data;
  }
  async function readQueue() {
    if (loading || !enabled()) return;
    loading = true;
    lastRows = rows();
    try {
      const entries = await rpc('queue');
      queue = new Map(entries.map(x=>[x.id,x.queued]));
      failed = false;
    } catch { failed = true; }
    finally { loading = false; sync(); }
  }
  function go(next, sheetId=null) {
    if (!enabled() || busy) return;
    if (active() && (id||view==='create') && frame.contentDocument?.querySelector(view==='create'?'.sheet-create-form':'.sheet-inline-edit-panel') &&
        !confirm('編集中の変更を破棄して移動しますか？')) return;
    view=next; id=sheetId; query=''; shop=''; pageKey='';
    if (!active()) nav.click();
    sync();
  }
  function sidebar(current, waiting) {
    if (nav.nextElementSibling!==sub) nav.after(sub);
    const key=JSON.stringify([current.map(r=>[r.id,r.name]),waiting.length,!!queue,failed,view,id,active()]);
    if (navKey===key) return;
    navKey=key;
    sub.replaceChildren();
    const add=(label,next,target,count)=>{
      const b=button('',()=>go(next,target),active() && (target ? target===id : view===next && !id) ? 'chosen':'');
      b.append(el('span',label));
      if (count!=null) b.append(el('small',count));
      sub.append(b);
    };
    for(const row of current.slice(0,3)) add(name(row),'current',row.id,'●');
    if(current.length>3) add('対応中をすべて表示','current',null,current.length);
    add('印刷待ち','waiting',null,failed?'!':queue?waiting.length:'…');
    add('過去のシート一覧','past',null);
  }
  const title = {current:'対応中',waiting:'印刷待ち',past:'過去のシート一覧'};
  function stageControls(row, target) {
    const input=el('input');
    input.placeholder='源氏名を入力';
    input.setAttribute('aria-label',name(row)+'の源氏名');
    input.maxLength=100;
    input.value=drafts.get(row.id)??row.stage_name??'';
    input.oninput=()=>drafts.set(row.id,input.value);
    const run=async print=>{
      if(busy) return;
      const stage=input.value.trim();
      if (!stage) { input.focus();appNotice('源氏名を入力してください');return; }
      const win=print?window.open('','_blank'):null;
      if(print&&!win){appNotice('ポップアップを許可してください');return;}
      busy=true; input.disabled=true;
      try {
        if(stage!==row.stage_name){
          await rpc('stage',{sheet_id:row.id,stage_name:stage,previous:row.stage_name});
          row.stage_name=stage;
          const latest=rows().find(x=>x.id===row.id);
          if(latest)latest.stage_name=stage;
          drafts.delete(row.id);
          publishSheetData();
        }
        if (print) await printRow(row,win);
        else appNotice('源氏名を保存しました');
      } catch(e){win?.close();appNotice(e.message);}
      finally {busy=false;input.disabled=false;sync();}
    };
    target.append(input,button('保存',()=>run(false)),button('印刷',()=>run(true),'dark'));
  }
  async function printRow(row,win) {
    const stage=row.stage_name;
    const complete=()=>{
      if(win.closed || !win.confirm('印刷できましたか？ OKで印刷待ちから過去のシートへ移動します。')) return;
      win.removeEventListener('afterprint',complete);
      rpc('printed',{sheet_id:row.id,stage_name:stage}).then(()=>{
        queue.delete(row.id);
        win.close();
        if(id===row.id)go('waiting'); else sync();
        void readQueue();
      }).catch(e=>{win.removeEventListener('afterprint',complete);appNotice(e.message);void readQueue();});
    };
    await frame.contentWindow.launchPrintRoster({row,win,complete});
  }
  function showList(items){
    bar.append(el('strong',title[view]),el('small',items.length+'件'));
    const search=el('input');
    search.type='search';search.placeholder='氏名・フリガナ・源氏名';search.value=query;
    const filter=el('select');
    filter.setAttribute('aria-label','店舗');
    filter.add(new Option('全店舗',''));
    for(const s of new Set(items.map(store).filter(Boolean)))filter.add(new Option(s,s));
    filter.value=shop;
    bar.append(search,filter,button('＋ 新規作成',()=>go('create')));
    const fill=()=>{
      query=search.value;shop=filter.value;
      list.replaceChildren();
      const waiting=view==='waiting';
      if (failed && view!=='current') {
        list.append(button('印刷状態を再取得',readQueue)); return;
      }
      if(!queue && view!=='current'){list.append(el('p','読み込み中…'));return;}
      const head=el('div','','desk-row labels');
      for(const t of [waiting?'採用日時':'受付日時','店舗','氏名',waiting?'源氏名・印刷':'状態',''])head.append(el('span',t));
      list.append(head);
      const key=query.trim().toLowerCase();
      for(const row of items){
        if(shop && store(row)!==shop || ![row.name,row.kana,row.stage_name].join(' ').toLowerCase().includes(key))continue;
        const line=el('div','','desk-row');
        const detail=()=>go(view,row.id);
        line.append(el('small',date(waiting?queue.get(row.id):row.submitted_at)),el('span',store(row)||'—'),button(name(row),detail,'person'));
        const actions=el('div','','desk-buttons');
        if(waiting)stageControls(row,actions);
        else actions.textContent=view==='current'?'対応中':[status(row),row.stage_name].filter(Boolean).join('　');
        line.append(actions,button('詳細',detail));
        list.append(line);
      }
      if(list.childElementCount===1)list.append(el('p','該当するシートはありません'));
    };
    search.oninput=filter.onchange=fill;
    fill();
  }
  function reservations(row) {
    const today=dateKey(new Date());
    const day=el('input');
    day.type='date';day.max=today;
    day.setAttribute('aria-label','面接日');
    const fixed=linked(row);
    day.value=fixed?.date.slice(0,10)||today;
    day.disabled=!!row.linkedInterviewId;
    const select=el('select');
    select.setAttribute('aria-label','面接予約');
    const label=r=>[r.date.slice(11,16),r.shop,r.name,r.staff].join('　');
    let candidates=[];
    const decide=kind=>{
      const record=candidates.find(r=>same(r.interviewId,select.value));
      if(!record || busy)return;
      if(frame.contentDocument.querySelector('.sheet-inline-edit-panel')){
        appNotice('編集中の内容を先に保存してください');return;
      }
      showDecisionPopup(record,kind,{row,label:label(record),save:async payload=>{
        if(busy)throw Error('処理中です');
        busy=true;
        try {
          await rpc('decide',{...payload,interview_id:record.interviewId,
            booking_shop:record.shop,day:record.date.slice(0,10),time:record.date.slice(11),
            staff:record.interviewerUserId||null});
        } finally {busy=false;}
        Object.assign(row,{status:kind,linkedInterviewId:record.interviewId});
        if(kind==='採用'){
          Object.assign(row,{hire_shop:payload.shop,stage_name:payload.stage_name});
          queue?.set(row.id,new Date().toISOString());
        }
        go(kind==='採用'?'waiting':'current',kind==='採用'?row.id:null);
        await Promise.allSettled([loadRealInterviewSheets(),refreshInterviewLists(),refreshLineInboxReadOnly(),readQueue()]);
        updateSidebarCounts();
        sync();
      }});
    };
    const yes=button('採用',()=>decide('採用'),'dark');
    const no=button('不採用',()=>decide('不採用'));
    const update=()=>{yes.disabled=no.disabled=!select.value;};
    const fill=()=>{
      const prev=select.value;
      candidates=interviews().filter(r=>r.date.slice(0,10)===day.value && day.value<=today &&
        ['面接予定','日程変更','来店済み','面接来た','面接済み','来店'].includes(r.status) &&
        (row.linkedInterviewId?same(row.linkedInterviewId,r.interviewId):!linkedSheetForInterview(r)))
        .sort((a,b)=>a.date.localeCompare(b.date));
      select.replaceChildren(new Option(candidates.length?'面接予約を選択':'該当する予約なし',''));
      candidates.forEach(r=>select.add(new Option(label(r),r.interviewId)));
      select.value=String(row.linkedInterviewId||prev);
      select.disabled=!!row.linkedInterviewId;
      update();
    };
    day.onchange=fill;select.onchange=update;fill();
    bar.append(day,select,yes,no);
    return fill;
  }
  let refreshOptions=null, lastInterviews;
  function sync() {
    const on=enabled();
    host.classList.toggle('with-desk',!!on);
    if(!on){
      sub.remove();navKey=pageKey='';
      frame.contentDocument?.documentElement?.classList.remove('desk-detail');
      return;
    }
    if(sheetDataState.status==='ready' && lastRows!==rows())void readQueue();
    const current=rows().filter(r=>group(r)==='current');
    const waiting=rows().filter(r=>group(r)==='waiting');
    sidebar(current,waiting);
    if(!active() || busy || (sheetDataState.status==='loading' && pageKey))return;
    const child=frame.contentWindow;
    if(!child.openDeskSheet)return;
    const doc=frame.contentDocument;
    if(!doc.getElementById('sheetDeskCss')){
      const css=doc.createElement('link');
      css.id='sheetDeskCss';css.rel='stylesheet';css.href='./sheet-desk.css?v=1';
      doc.head.append(css);
    }
    frame.contentDocument.documentElement.classList.add('desk-detail');
    const row=id && rows().find(r=>r.id===id);
    const items=rows().filter(r=>group(r)===view);
    const key=view==='create'?'create':JSON.stringify([view,id,failed,!!queue,row?[status(row),row.linkedInterviewId,row.name,group(row)]:
      items.map(r=>[r.id,status(r),r.name,r.stage_name,store(r)]),sheetDataState.status==='error']);
    if(key===pageKey){
      if(lastInterviews!==interviews()){lastInterviews=interviews();refreshOptions?.();}
      return;
    }
    if(frame.contentDocument.querySelector('.sheet-inline-edit-panel') && pageKey)return;
    refreshOptions=null;
    pageKey=key;
    bar.replaceChildren();list.replaceChildren();
    host.classList.toggle('show-detail',!!row||view==='create');
    if(!row)frame.contentDocument.querySelectorAll('.sheet-inline-edit-panel').forEach(p=>p.remove());
    if(view==='create'){
      bar.append(button('戻る',()=>go('current')),el('strong','新規作成'));
      frame.contentDocument.getElementById('sheetCreateButton').click();return;
    }
    if(!row){
      if(sheetDataState.status==='error'){list.append(button('シートを再取得',loadRealInterviewSheets));return;}
      showList(items);return;
    }
    bar.append(button('‹ '+title[view],()=>go(view)),el('strong',name(row)));
    if(group(row)==='current')refreshOptions=reservations(row);
    else {
      bar.append(el('small',[store(row),status(row)].join('　')));
      if(group(row)==='waiting')stageControls(row,bar);
      else if(hired(row)&&queue&&!failed)bar.append(button('再印刷',()=>child.launchPrintRoster({row}),'dark'));
    }
    if(!child.openDeskSheet(id)){
      pageKey='';
      host.classList.remove('show-detail');
      list.textContent='シートを読み込み中…';
    }
  }
  window.sheetDesk={enabled,sync};
  window.addEventListener('interview-auth-ready',sync);
  desktop.addEventListener('change',()=>{sync();if(!desktop.matches)frame.contentWindow.location.reload();});
  frame.addEventListener('load',()=>{
    pageKey='';

    sync();
  });
  nav.addEventListener('click',event=>{
    if(event.isTrusted && enabled() && view!=='create' && !frame.contentDocument?.querySelector('.sheet-inline-edit-panel')){view='current';id=null;pageKey='';}
    if(!enabled())return;
    queueMicrotask(()=>{
      if(!id&&view==='current'){
        const only=rows().filter(r=>group(r)==='current');
        if(only.length===1)id=only[0].id;
      }
      sync();
    });
  });
  new MutationObserver(sync).observe(host.parentElement,{attributes:true,attributeFilter:['class']});
  sync();
})();
