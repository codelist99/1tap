(function(){
  "use strict";

  var settings = document.body.dataset;
  var $ = function(s, r){ return (r||document).querySelector(s); };
  var $$ = function(s, r){ return Array.prototype.slice.call((r||document).querySelectorAll(s)); };
  var POSTHOG_STORAGE_KEY = "posthog_lead_distinct_id";
  var POSTHOG_DISTINCT_ID_PATTERN = /^lead:[A-Za-z0-9-]{16,100}$/;
  var copyrightYear = document.getElementById("year");

  function track(eventName, properties) {
    if (window.confirmationTracking) {
      window.confirmationTracking.capture(eventName, properties);
      return;
    }
    if (window.posthog && typeof window.posthog.capture === "function") {
      window.posthog.capture(eventName, properties);
    }
  }

  function getStoredPosthogDistinctId() {
    var distinctId = "";

    try {
      distinctId = window.localStorage.getItem(POSTHOG_STORAGE_KEY) || "";
    } catch (error) {
      // Fall through to session storage when durable storage is unavailable.
    }

    if (!distinctId) {
      try {
        distinctId = window.sessionStorage.getItem(POSTHOG_STORAGE_KEY) || "";
      } catch (error) {
        return "";
      }
    }

    return POSTHOG_DISTINCT_ID_PATTERN.test(distinctId) ? distinctId : "";
  }

  function restorePosthogIdentity() {
    var distinctId = getStoredPosthogDistinctId();

    if (distinctId && window.posthog && typeof window.posthog.identify === "function") {
      window.posthog.identify(distinctId, {
        lifecycle_stage: "customer"
      });
    }

    return Boolean(distinctId);
  }

  var identityRestored = restorePosthogIdentity();

  if (copyrightYear) {
    copyrightYear.textContent = String(new Date().getFullYear());
  }

  track("order_created", {
    checkout_provider: "commas",
    identity_restored: identityRestored
  });

  // Funnel events contain progress only. Questionnaire answers stay in this browser.
  function emit(name, detail) {
    var properties = {};
    ['step', 'seconds', 'phase', 'doc', 'descriptor', 'reason', 'attempt'].forEach(function(key) {
      if (detail && detail[key] !== undefined) properties[key] = detail[key];
    });
    track('ft_' + name, properties);
    if (name === 'call_click') track('success_coach_call_clicked', {phone_number: detail.phone_number});
    if (name === 'login_click') track('partner_center_login_clicked');
  }

  // ---------- questions ----------
  var QUESTIONS = [
    { id:'q1', kind:'scale', q:'How comfortable are you with computers?', lo:'1 · I need help with the basics', hi:'10 · I could build a site myself', helper:'No wrong answer — this just tells your coach how much of the setup to do <em>for</em> you.' },
    { id:'q2', kind:'scale', q:'How serious are you about building a second income from home?', lo:'1 · Just looking', hi:"10 · I'm all in — let's go", helper:'Coaches prioritize their most committed members. Be honest.' },
    { id:'q3', kind:'stack', q:'How many hours a week can you put into your program?', opts:['2–5 hours a week','5–10 hours a week','10–20 hours a week','As much as it takes'], helper:'Your coach builds your weekly plan around this.' },
    { id:'q4', kind:'stack', q:'How do you learn best?', opts:['One-on-one with my coach','In a group session','On my own with the materials'], helper:'This sets how your coach delivers your training. <strong>Last question — your coach is next.</strong>' }
  ];
  var answers = {};
  var qi = 0;

  // ---------- customer lookup and browser-only progress ----------
  function digits(s){ return String(s||'').replace(/\D/g,''); }
  function fmt(d){ d = digits(d); if(d.length===11 && d[0]==='1') d = d.slice(1); return d.length===10 ? d.slice(0,3)+'-'+d.slice(3,6)+'-'+d.slice(6) : d; }
  var params = new URLSearchParams(location.search);
  // URLSearchParams decodes both + and %20. Insert names only as plain text.
  var customerName = (params.get('name') || '').trim().replace(/\s+/g, ' ');
  var firstName = customerName.split(' ')[0];
  if(customerName.length > 150 || !/^[\p{L}\p{M}][\p{L}\p{M}'’.-]{0,49}$/u.test(firstName)) firstName = '';
  if(firstName){
    $('#welcomeName').textContent = ', ' + firstName;
    $('#callHeroTitle').textContent = firstName + ', call your Success Coach now';
    $('#buildTitle').textContent = 'Building your profile, ' + firstName + '…';
    $('#matchTitle').textContent = 'Finding your Success Coach, ' + firstName + '…';
  }
  var customerEmail = (params.get('email') || '').trim();
  var validEmail = customerEmail.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail);
  var customerPhone = '';
  ['phone', 'customer_phone', 'cphone', 'ph'].some(function(k){ if(params.get(k)){ customerPhone = digits(params.get(k)); return true; } });
  var coachPhone = '';
  // Email-only checkout redirects must not share the anonymous customer's timer.
  var customerKey = validEmail ? 'email:' + customerEmail.toLowerCase() : (customerPhone || 'anon');
  var stateKey = 'ft_state_' + customerKey;
  var holdKey  = 'ft_hold_'  + customerKey;
  function lsGet(k){ try{ return JSON.parse(localStorage.getItem(k)||'null'); }catch(e){ return null; } }
  function lsSet(k,v){ try{ localStorage.setItem(k, JSON.stringify(v)); }catch(e){} }
  function lsDel(k){ try{ localStorage.removeItem(k); }catch(e){} }
  // ?reset=1 wipes this customer's progress + timer, then cleans the URL.
  if(params.get('reset')){ lsDel(stateKey); lsDel(holdKey); params.delete('reset'); try{ history.replaceState(null,'',location.pathname+(params.toString()?'?'+params.toString():'')); }catch(e){} emit('state_reset'); }

  var simulateCoachFailure = params.get('simulate_coach_failure') === '1';
  var lookupAttempt = 0;
  async function lookupCoach(){
    // Exercise the normal retry flow without sending an API request.
    if(simulateCoachFailure){
      lookupAttempt++;
      coachPhone = '';
      emit('coach_lookup_fail', {attempt:lookupAttempt, reason:'simulated'});
      return false;
    }
    if(!validEmail){ emit('coach_lookup_skipped'); return false; }
    lookupAttempt++;
    var controller = new AbortController();
    var timeout = setTimeout(function(){ controller.abort(); }, 17000);
    try {
      var response = await fetch('/api/confirmation/coach-phone', {
        method: 'POST',
        headers: {'Content-Type':'application/x-www-form-urlencoded'},
        body: new URLSearchParams({email:customerEmail}).toString(),
        signal: controller.signal
      });
      if(!response.ok) throw new Error('Coach lookup unavailable');
      var result = await response.json();
      if(!result || typeof result.phone !== 'string' || !/^[1-9]\d{9,14}$/.test(result.phone)) throw new Error('Invalid coach number');
      coachPhone = result.phone;
      emit('coach_lookup_ok', {attempt:lookupAttempt});
      return true;
    } catch(error) {
      coachPhone = '';
      emit('coach_lookup_fail', {attempt:lookupAttempt});
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }
  var lookupPromise;
  function ensureCoachLookup(){
    if(!lookupPromise) lookupPromise = lookupCoach();
    return lookupPromise;
  }

  // ---------- step machine ----------
  var heroes = $$('[data-hero]'), steps = $$('[data-step]');
  function showHero(n){ heroes.forEach(function(h){ h.hidden = h.getAttribute('data-hero')!==n; }); }
  function setHdr(state){ // 'setup' | 'activate'
    var s = $$('.hdr__step');
    s[1].classList.toggle('now', state==='setup'); s[1].classList.toggle('done', state==='activate');
    s[2].classList.toggle('now', state==='activate');
  }
  function go(name){
    if(name==='call' && !coachPhone) name='unavailable';
    steps.forEach(function(s){ s.hidden = s.getAttribute('data-step')!==name; });
    $('#compliance').hidden = name!=='call';
    $('#loginSlot').hidden = name!=='call';
    window.scrollTo({top:0, behavior:'smooth'});
    emit('step', {step:name});
    if(name==='pitch'){ showHero('pitch'); setHdr(''); }
    else if(name==='charge'){ showHero('setup'); setHdr('setup'); $('#setupHeroTitle').textContent='One quick thing before your Success Coach gets started.'; $('#progSetupLbl').textContent='VIP SETUP'; $('#hdrSetupLbl').textContent='VIP SETUP'; }
    else if(name==='q'){ showHero('setup'); setHdr('setup'); $('#setupHeroTitle').textContent=firstName ? firstName + ", let's get your Success Coach up to speed." : "Let's get your Success Coach up to speed."; }
    else if(name==='build'){ showHero('build'); setHdr('activate'); $('#hdrSetupLbl').textContent='VIP SETUP'; runBuild(); }
    else if(name==='review'){ showHero('build'); setHdr('activate'); renderReview(); $('#reviewTitle').focus({preventScroll:true}); }
    else if(name==='match'){ showHero('build'); setHdr('activate'); $('#matchTitle').focus({preventScroll:true}); runMatch(); }
    else if(name==='retry'){ showHero('build'); setHdr('activate'); $('#retryTitle').focus({preventScroll:true}); }
    else if(name==='unavailable'){ showHero('build'); setHdr('activate'); $('#unavailableTitle').focus({preventScroll:true}); emit('coach_unavailable', {attempt:lookupAttempt}); }
    else if(name==='call'){ showHero('call'); setHdr('activate'); $('#hdrSetupLbl').textContent='VIP SETUP'; lsSet(stateKey,{step:'call',answers:answers}); setupCall(); }
  }
  $$('[data-go]').forEach(function(b){ b.addEventListener('click', function(){
    var t = b.getAttribute('data-go');
    if(t==='charge'){ emit('vip_pitch_cta'); go('charge'); }
    else if(t==='q1'){ emit('charge_acknowledged',{descriptor:$('[data-desc]').textContent}); qi=0; renderQ(); go('q'); }
    else if(t==='match'){ emit('answers_confirmed'); go('match'); }
  }); });

  // ---------- question rendering ----------
  function renderQ(){
    var q = QUESTIONS[qi], n = qi+1;
    $('#qNum').textContent = 'QUESTION '+n+' OF 4';
    $('#progSetupLbl').textContent = 'VIP SETUP · '+n+'/4';
    $('#hdrSetupLbl').textContent = 'VIP SETUP · '+n+'/4';
    $('#qText').textContent = q.q;
    $('#qHelper').innerHTML = q.helper;
    var box = $('#qOpts'); box.innerHTML = ''; box.className = q.kind==='scale' ? 'scale' : ('stack' + (q.opts && q.opts.length===4 ? ' four':''));
    var anc = $('#qAnchors'); anc.hidden = q.kind!=='scale';
    if(q.kind==='scale'){ anc.children[0].textContent=q.lo; anc.children[1].textContent=q.hi; }
    var vals = q.kind==='scale' ? [1,2,3,4,5,6,7,8,9,10] : q.opts;
    vals.forEach(function(v){
      var b = document.createElement('button'); b.type='button';
      b.className = 'opt' + (q.kind==='stack' ? ' opt--row' : '');
      if(q.kind==='stack'){ b.innerHTML = '<span>'+v+'</span><i><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5L20 7"/></svg></i>'; }
      else b.textContent = v;
      if(answers[q.id]===v) b.classList.add('sel');
      b.addEventListener('click', function(){ answers[q.id]=v; $$('.opt',box).forEach(function(o){o.classList.remove('sel');}); b.classList.add('sel'); $('#qNext').disabled=false; emit('answer'); });
      box.appendChild(b);
    });
    $('#qNext').disabled = answers[q.id]===undefined;
  }
  $('#qNext').addEventListener('click', function(){
    if(answers[QUESTIONS[qi].id]===undefined) return;
    if(qi < QUESTIONS.length-1){ qi++; renderQ(); window.scrollTo({top:0,behavior:'smooth'}); }
    else { emit('questions_complete'); go('build'); }
  });
  $('[data-back]').addEventListener('click', function(){
    if(qi>0){ qi--; renderQ(); } else { go('charge'); }
  });

  // ---------- interstitial ----------
  function runBuild(){
    var items = $$('#buildList .bullet'); items.forEach(function(i){ i.classList.add('pending'); i.querySelector('i').innerHTML=''; });
    var per = Math.max(600, Number(settings.interstitialMs)/3);
    items.forEach(function(it, k){ setTimeout(function(){ it.classList.remove('pending'); it.querySelector('i').innerHTML='<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5L20 7"/></svg>'; }, per*(k+1)); });
    setTimeout(function(){ go('review'); }, per*3);
  }

  function renderReview(){
    var list = $('#answerReview');
    list.replaceChildren();
    QUESTIONS.forEach(function(q){
      var row = document.createElement('div');
      var question = document.createElement('dt');
      var answer = document.createElement('dd');
      question.textContent = q.q;
      answer.textContent = q.kind==='scale' ? answers[q.id] + ' / 10' : answers[q.id];
      row.appendChild(question); row.appendChild(answer); list.appendChild(row);
    });
  }

  var matchPromise;
  function runMatch(){
    if(!matchPromise) matchPromise = matchCoach();
    return matchPromise;
  }
  async function matchCoach(){
    var items = $$('#matchList .bullet');
    var per = Number(settings.coachMatchStepMs) || 1750;
    items.forEach(function(item, index){
      item.classList.add('pending');
      item.querySelector('i').innerHTML = '';
      setTimeout(function(){
        item.classList.remove('pending');
        item.querySelector('i').innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5L20 7"/></svg>';
      }, per*(index+1));
    });
    // Leave the final check visible briefly before showing the call screen.
    var results = await Promise.all([
      new Promise(function(resolve){ setTimeout(resolve, per*items.length+300); }),
      ensureCoachLookup()
    ]);
    if(results[1]){ go('call'); return; }
    // Missing email cannot be fixed by waiting for order sync.
    if(!validEmail && !simulateCoachFailure){ go('unavailable'); return; }
    var maxRetries = Math.max(0, Math.floor(Number(settings.coachMaxRetries) || 0));
    for(var retry=0; retry<maxRetries; retry++){
      go('retry');
      await waitForCoachRetry();
      if(await lookupCoach()){ go('call'); return; }
    }
    go('unavailable');
  }

  function waitForCoachRetry(){
    var seconds = Number(settings.coachRetrySeconds) || 30;
    var deadline = Date.now() + seconds*1000;
    var clock = $('#coachRetryClock'), status = $('#coachRetryStatus');
    status.textContent = "We'll check again when the countdown finishes.";
    emit('coach_lookup_retry_wait', {attempt:lookupAttempt+1, seconds:seconds});
    return new Promise(function(resolve){
      function render(){ clock.textContent = mmss(Math.ceil((deadline-Date.now())/1000)); }
      render();
      var tick = setInterval(render, 1000);
      setTimeout(function(){
        clearInterval(tick);
        clock.textContent = '0:00';
        status.textContent = "Checking your coach's availability…";
        resolve();
      }, seconds*1000);
    });
  }

  // ---------- hold countdown ----------
  // Stored per customer: { start, expired, reopened, reopenStart, done }
  //  - first visit: 5:00 from `start`
  //  - buyer returns after expiry (page load with expired hold): ONE re-opened hold of
  //    `reopenHoldSeconds` from `reopenStart`
  //  - after that expires: `done` — expired state + login on every visit
  var holdTick = null;
  function mmss(sec){ sec=Math.max(0,sec); return Math.floor(sec/60)+':'+('0'+(sec%60)).slice(-2); }
  function startHold(){
    var total = Number(settings.holdSeconds), reTotal = Number(settings.reopenHoldSeconds);
    var el = $('#hold'), clock = $('#holdClock'), txt = $('#holdTxt');
    var st = lsGet(holdKey);
    if(!st){ st = {start: Date.now()}; lsSet(holdKey, st); emit('hold_started',{seconds:total}); }
    // Returning after the first hold expired, and not yet re-opened -> re-open once (on page load only)
    var firstLeft = total - Math.floor((Date.now()-st.start)/1000);
    if(firstLeft<=0 && !st.reopened && !st.done){ st.reopened = true; st.reopenStart = Date.now(); lsSet(holdKey, st); emit('hold_reopened',{seconds:reTotal}); }
    function render(){
      var left, phase;
      if(st.reopened){ left = reTotal - Math.floor((Date.now()-st.reopenStart)/1000); phase='reopen'; }
      else { left = total - Math.floor((Date.now()-st.start)/1000); phase='first'; }
      if(left<=0){
        clearInterval(holdTick); el.className='hold expired'; clock.textContent='0:00';
        txt.innerHTML = '<b>Your hold has expired</b> — call now and we\'ll try to get you back in.';
        if(phase==='reopen' && !st.done){ st.done = true; lsSet(holdKey, st); }
        if(!st.expired){ st.expired = true; lsSet(holdKey, st); emit('hold_expired',{phase:phase}); }
        // login only once the FINAL clock is gone (first clock expiring live on-page also counts)
        revealLogin();
        return;
      }
      el.className = 'hold' + (phase==='reopen' ? ' reopen' : '') + (left<=60 ? ' urgent' : '');
      clock.textContent = mmss(left);
      txt.innerHTML = phase==='reopen'
        ? '<b>We\'ve re-opened your spot</b> for <b>'+mmss(left)+'</b>. After that it goes to the next member in line.'
        : 'Your spot is held for <b>'+mmss(left)+'</b>. After that it goes to the next member in line.';
    }
    clearInterval(holdTick); holdTick = setInterval(render, 1000); render();
  }

  // ---------- call screen ----------
  var callSetup = false;
  function setupCall(){
    var btn = $('#callBtn'), num = $('#callNum');
    var d = coachPhone;
    num.textContent = fmt(d);
    btn.href = 'tel:' + (d.length===10 ? '1'+d : d);
    btn.classList.add('pulse');
    emit('call_screen');
    startHold();
    if(callSetup) return; callSetup = true;
    btn.addEventListener('click', function(){
      emit('call_click', {phone_number: fmt(d)});
      btn.classList.remove('pulse'); btn.classList.add('calling');
      $('#callLbl').textContent = 'Calling your Success Coach…';
      num.textContent = "Didn't connect? Tap to call again · " + fmt(d);
    });
  }
  function revealLogin(){
    var slot = $('#loginSlot'); if(slot.children.length) return;
    var card = document.createElement('section'); card.className='login-card';
    card.innerHTML = '<p class="eyebrow" style="color:var(--ink-4)">AFTER YOUR CALL</p><b>Finished setting up with your coach?</b><p>Log in to the Partner Center to access your program.</p>'
      + '<a class="btn btn--ghost" id="partner-center-login">Log in to the Partner Center <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M12 5l7 7-7 7"/></svg></a>'
      + '<p class="muted">Haven\'t called yet? Your coach can\'t unlock your program until you do.</p>';
    $('a', card).href = settings.loginUrl;
    slot.appendChild(card);
    emit('login_revealed');
    $('a', card).addEventListener('click', function(){ emit('login_click'); });
  }

  // Existing disclosure pages remain the single source for legal copy.
  (function(){
    var modal = $('#legalModal'), body = $('#legalBody'), title = $('#legalTitle');
    var closeBtn = $('#legalClose'), lastFocus = null, controller = null;
    var titles = {terms:'Terms and Conditions', privacy:'Privacy Policy', earnings:'Earnings Disclaimer'};

    async function open(link){
      if(controller) controller.abort();
      var current = new AbortController(); controller = current;
      title.textContent = titles[link.getAttribute('data-legal')];
      body.textContent = 'Loading…';
      body.setAttribute('aria-busy', 'true');
      body.scrollTop = 0; modal.hidden = false; document.body.classList.add('modal-open');
      lastFocus = document.activeElement; closeBtn.focus();
      var timeout = setTimeout(function(){ current.abort(); }, 8000);
      try {
        var response = await fetch(link.href, {signal:current.signal});
        if(!response.ok) throw new Error('Disclosure unavailable');
        var doc = new DOMParser().parseFromString(await response.text(), 'text/html');
        var content = doc.querySelector('main') || doc.body;
        // Use the existing document content with the sample modal's typography.
        $$('script, style, link, meta, iframe, object, embed', content).forEach(function(el){ el.remove(); });
        $$('*', content).forEach(function(el){
          Array.prototype.slice.call(el.attributes).forEach(function(attr){
            if(['class', 'style', 'id'].indexOf(attr.name) !== -1 || attr.name.indexOf('on') === 0) el.removeAttribute(attr.name);
          });
        });
        if(controller !== current || modal.hidden) return;
        body.replaceChildren.apply(body, Array.prototype.slice.call(content.childNodes));
      } catch(error) {
        if(controller !== current || modal.hidden) return;
        body.textContent = 'Unable to load this document. ';
        var fallback = document.createElement('a');
        fallback.href = link.href; fallback.target = '_blank'; fallback.rel = 'noopener';
        fallback.textContent = 'Open ' + title.textContent;
        body.appendChild(fallback);
      } finally {
        clearTimeout(timeout);
        if(controller === current) body.removeAttribute('aria-busy');
      }
      emit('legal_open',{doc:link.getAttribute('data-legal')});
    }
    function close(){
      if(modal.hidden) return;
      if(controller) controller.abort();
      controller = null; modal.hidden = true; document.body.classList.remove('modal-open');
      if(lastFocus && lastFocus.focus) lastFocus.focus();
    }
    $$('[data-legal]').forEach(function(a){ a.addEventListener('click', function(e){ e.preventDefault(); void open(a); }); });
    closeBtn.addEventListener('click', close);
    modal.addEventListener('click', function(e){ if(e.target===modal) close(); });
    document.addEventListener('keydown', function(e){
      if(modal.hidden) return;
      if(e.key==='Escape') close();
      if(e.key==='Tab'){
        var focusable = $$('button, a[href]', modal), first = focusable[0], last = focusable[focusable.length-1];
        if(e.shiftKey && document.activeElement===first){ e.preventDefault(); last.focus(); }
        else if(!e.shiftKey && document.activeElement===last){ e.preventDefault(); first.focus(); }
      }
    });
  })();

  // ---------- start ----------
  var saved = lsGet(stateKey);
  if(saved && saved.step==='call'){
    // Buyer already reached the call screen before: resume without repeating questions.
    if(saved.answers) answers = saved.answers;
    emit('resume',{step:'call'});
    go('match');
  } else {
    go('pitch');
  }
  emit('page_view');
})();
