import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ArrowUpRight, Check, CheckCircle2, ChevronDown, CircleAlert, Cloud, Command,
  Eye, FlaskConical, KeyRound, LoaderCircle, MessageCircle, Mic, Monitor, MousePointer2,
  Settings, ShieldCheck, Square, Terminal, X } from 'lucide-react';
import './styles.css';
import providers from '../vision-providers.json';

const api = window.freefall;
const providerSetting = 'freefall.visionProvider';
function initialProvider() {
  const saved = localStorage.getItem(providerSetting);
  return Object.hasOwn(providers, saved) ? saved : 'nvidia';
}

function errorText(error) {
  return String(error?.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');
}

function AnswerMarkdown({ text, onLinkError }) {
  return (
    <div className="answer-markdown">
      <Markdown
        skipHtml
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => {
            if (!href || !/^https?:\/\//i.test(href)) return <span>{children}</span>;
            return <a href={href} title={href} onClick={event => {
              event.preventDefault();
              api.openAnswerLink(href).catch(onLinkError);
            }}>{children}</a>;
          },
          img: ({ alt }) => alt ? <span>{alt}</span> : null,
          table: ({ children }) => <div className="answer-table"><table>{children}</table></div>,
        }}
      >{text}</Markdown>
    </div>
  );
}

function App() {
  const [page, setPage] = useState('workspace');
  const [providerId, setProviderId] = useState(initialProvider);
  const [statuses, setStatuses] = useState({});
  const provider = providers[providerId];
  const hosted = Boolean(provider.credential);
  const status = statuses[providerId] || { loading: true };
  const [task, setTask] = useState('');
  const [busy, setBusy] = useState(false);
  const [run, setRun] = useState(null);
  const [notice, setNotice] = useState('');
  const [key, setKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [listening, setListening] = useState(false);
  const [checking, setChecking] = useState(false);
  const [diagnosis, setDiagnosis] = useState(null);
  const [showLog, setShowLog] = useState(false);
  const taskInput = useRef(null);
  const activity = useRef(null);
  const watchRef = useRef(false);

  async function refreshStatus() {
    try {
      const result = await api.status(providerId);
      setStatuses(current => ({ ...current, [providerId]: result }));
    }
    catch (error) {
      setStatuses(current => ({ ...current, [providerId]: { configured: false, nativeReady: false } }));
      setNotice(errorText(error));
    }
  }

  useEffect(() => {
    if (!api) { setNotice('Open Freefall using the desktop launcher.'); return; }
    return api.onRunEvent(event => {
      if (event.event === 'idle') { setBusy(false); watchRef.current = false; try { window.speechSynthesis?.cancel(); } catch {} return; }
      const answer = event.event === 'line' && event.message.startsWith('say: ') ? event.message.slice(5) : '';
      if (answer && watchRef.current) {
        try {
          const speech = window.speechSynthesis;
          const voices = speech?.getVoices().filter(voice => voice.localService) || [];
          const voice = voices.find(voice => voice.default) || voices[0];
          if (voice) {
            const utterance = new SpeechSynthesisUtterance(answer);
            utterance.voice = voice;
            utterance.rate = 1.05;
            speech.cancel();
            speech.speak(utterance);
          }
        } catch { /* The text response is still available. */ }
      }
      setRun(previous => {
        if (!previous) return previous;
        if (event.event === 'stage') return { ...previous, phase: 'running', stage: event.message };
        if (event.event === 'line') {
          const stopped = previous.stopped || event.message.startsWith('stopped:');
          const failure = event.message.startsWith('log: brain error ') ? event.message.slice(17) :
            event.message.startsWith('error: ') && !previous.failure ? event.message.slice(7) : previous.failure;
          return { ...previous, lines: [...previous.lines, event.message], stopped, failure,
            answers: answer ? [...previous.answers, answer] : previous.answers };
        }
        if (event.event === 'done') {
          const phase = previous.stopped ? 'stopped' : event.status;
          return { ...previous, phase, stage: (phase === 'error' && previous.failure) || event.message ||
            (phase === 'complete' ? 'Task complete' : 'Task stopped') };
        }
        if (event.event === 'error') return { ...previous, phase: 'error', stage: event.message };
        return previous;
      });
    });
  }, []);

  useEffect(() => { if (api) refreshStatus(); }, [providerId]);

  function chooseProvider(event) {
    const id = event.target.value;
    localStorage.setItem(providerSetting, id);
    setProviderId(id);
    setKey('');
    setDiagnosis(null);
    setNotice('');
  }

  useEffect(() => {
    if (page === 'workspace' && run) activity.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    if (run?.phase === 'error') setShowLog(true);
  }, [page, run?.phase]);

  async function start(mode = 'drive', kind = 'task') {
    if (busy || listening) return;
    if (kind !== 'demo' && !status.configured) { setPage('settings'); return; }
    if (kind === 'task' && !task.trim()) return;
    const label = kind === 'demo' ? 'Offline demo' : kind === 'verify' ? 'Vision test' : kind === 'watch' ? 'Watching you — narration' : task.trim();
    watchRef.current = kind === 'watch';
    setRun({ label, mode, kind, phase: 'starting', stage: kind === 'demo' ? 'Starting demo' : 'Waiting for permission', lines: [], answers: [] });
    setNotice(''); setShowLog(false); setBusy(true); setPage('workspace');
    try {
      const result = await api.start({ kind, mode, task, provider: providerId });
      if (!result.started) { setBusy(false); watchRef.current = false; setRun(null); }
      else if (kind === 'task' && result.mode === 'dry-run' && mode === 'drive') {
        setNotice('Screen description uses Ask.');
      }
    } catch (error) {
      setBusy(false); watchRef.current = false;
      setRun(previous => ({ ...previous, phase: 'error', stage: errorText(error) }));
    }
  }

  async function dictate() {
    setListening(true); setNotice('');
    try {
      const result = await api.dictate();
      if (result.text) {
        setTask(current => `${current.trim()} ${result.text}`.trim().slice(0, 4000));
        taskInput.current?.focus();
      } else setNotice('No speech detected. You can try again or type your request.');
    } catch (error) { setNotice(errorText(error)); }
    finally { setListening(false); }
  }

  async function saveKey(event) {
    event.preventDefault();
    if (!key.trim() || saving) return;
    setSaving(true); setNotice('');
    try {
      await api.saveKey(providerId, key.trim());
      setKey(''); setDiagnosis(null);
      await refreshStatus();
      setNotice(`${provider.name} key saved securely.`);
    } catch (error) { setNotice(errorText(error)); }
    finally { setSaving(false); }
  }

  async function diagnose() {
    setChecking(true); setNotice('');
    try { setDiagnosis(await api.diagnose(providerId)); }
    catch (error) { setNotice(errorText(error)); }
    finally { await refreshStatus(); setChecking(false); }
  }

  async function stop() {
    setRun(previous => ({ ...previous, stage: 'Stopping safely…' }));
    try { await api.stop(); } catch (error) { setNotice(errorText(error)); }
  }

  const ready = status.configured && status.nativeReady;
  const active = run && ['starting', 'running'].includes(run.phase);
  const canRun = !busy && !listening && !status.loading && status.nativeReady && task.trim().length > 0;
  const canWatch = !busy && !listening && !status.loading && status.nativeReady && status.configured;

  return (
    <div className="assistant-shell">
      <header className="assistant-header">
        <div className="brand"><div className="brand-icon"><Command size={21} strokeWidth={2.3}/></div><span>freefall<span className="brand-dot">.</span></span></div>
        <div className="header-actions"><span className="model-status"><span className={`status-dot ${ready ? 'online' : ''}`}/>{status.loading ? 'Connecting' : ready ? provider.modelLabel : 'Setup needed'}</span>
          <button className="icon-button" title={page === 'settings' ? 'Back to assistant' : 'Settings'} aria-label={page === 'settings' ? 'Back to assistant' : 'Settings'} onClick={() => setPage(page === 'settings' ? 'workspace' : 'settings')}>{page === 'settings' ? <X size={20}/> : <Settings size={20}/>}</button></div>
      </header>
      <main className="assistant-content">
        {notice && <div className="notice" role="status"><CircleAlert size={17}/><span>{notice}</span><button className="icon-button" aria-label="Dismiss message" onClick={() => setNotice('')}><X size={16}/></button></div>}
        {page === 'settings' ? (
          <section className="settings-page">
            <h1>Settings</h1><p className="subtitle">Your model and connection.</p>
            <div className="card settings-card">
              <div className="card-title"><div className="feature-icon"><Cloud size={22}/></div><div><h2>Vision provider</h2></div><span className={`pill ${status.configured ? 'good' : ''}`}>{status.loading ? 'Checking setup' : status.configured ? (hosted ? 'Key saved' : 'Model installed') : 'Setup required'}</span></div>
              <label className="provider-field" htmlFor="vision-provider">Provider
                <select id="vision-provider" value={providerId} onChange={chooseProvider} disabled={busy || saving || checking}>
                  {Object.entries(providers).map(([id, entry]) => <option value={id} key={id}>{entry.name}</option>)}
                </select>
              </label>
              <div className="model-detail"><span>Model</span><strong>{provider.modelLabel}</strong></div>
              <div className="model-detail"><span>Endpoint</span><strong>{new URL(provider.endpoint).host}</strong></div>
              {providerId === 'groq' && <p className="field-help">Free plan lists 100 requests per day and 8,000 tokens per minute. A task can use several requests.</p>}
              {hosted ? <form onSubmit={saveKey} className="key-form">
                <label htmlFor="api-key">{provider.name} API key</label>
                <div className="secret-input"><KeyRound size={17}/><input id="api-key" type="password" autoComplete="off" value={key} onChange={event => setKey(event.target.value)} placeholder={status.configured ? 'Enter a new key to replace the saved one' : `Paste your ${provider.name} key`}/></div>
                <p className="field-help">Stored securely for your Windows account.</p>
                <div className="settings-actions"><button type="submit" className="button primary" disabled={busy || saving || checking || !key.trim()}>{saving ? <LoaderCircle size={16} className="spin"/> : <Check size={16}/>} Save key</button><button type="button" className="button secondary" onClick={() => api.openProviderKey(providerId)}>Get a free key <ArrowUpRight size={15}/></button></div>
              </form> : <p className="field-help">Screenshots stay on this computer. No API key or hosted usage quota. {status.issue}</p>}
            </div>
            <div className="card settings-card"><div className="card-title"><div className="feature-icon"><FlaskConical size={22}/></div><div><h2>Connection check</h2><p>Check API authentication and vision availability using synthetic data.</p></div></div>
              <button className="button secondary" disabled={(hosted && !status.configured) || busy || saving || checking} onClick={diagnose}>{checking ? <LoaderCircle size={16} className="spin"/> : <FlaskConical size={16}/>} Check {providerId === 'nvidia' ? 'NVIDIA' : providerId === 'ollama' ? 'Ollama' : provider.name}</button>
              {diagnosis && <div className="diagnosis">{['text','vision'].map(name => { const item = diagnosis[name]; return <div key={name} className="diagnosis-row"><strong>{name === 'text' ? 'Text' : 'Vision'}</strong><span className={item.verified ? 'ok' : 'warning'}>HTTP {item.status || '—'} · {item.message}</span></div>; })}</div>}
              <div className="settings-actions test-actions"><button className="button secondary" disabled={busy || !status.nativeReady} onClick={() => start('dry-run', 'demo')}>Offline demo</button><button className="button secondary" disabled={busy || !ready} onClick={() => start('dry-run', 'verify')}>Vision test</button></div>
            </div>
          </section>
        ) : (
          <>
            <div className="assistant-welcome"><div className="welcome-mark"><Eye size={33} strokeWidth={1.5}/></div><h1>What do you want to do?</h1><p className="subtitle">Tell Freefall what you need. It can read your current screen or act on it.</p></div>
            {!status.loading && !status.configured && <div className="setup-banner"><div className="setup-icon"><KeyRound size={19}/></div><div><strong>Connect a vision provider</strong><p>Set up local vision or use a hosted API key.</p></div><button className="button secondary" onClick={() => setPage('settings')}>Set up</button></div>}
            <section className="prompt-card card">
              <div className="prompt-status"><Monitor size={16}/><span>Current desktop</span><span className="prompt-divider"/><ShieldCheck size={15}/><span>Permission required</span></div>
              <textarea ref={taskInput} id="task" aria-label="What do you want Freefall to do?" value={task} maxLength={4000} disabled={busy || listening} onChange={event => setTask(event.target.value)} onKeyDown={event => { if (event.ctrlKey && event.key === 'Enter' && canRun) { event.preventDefault(); start('drive'); } }} placeholder="Ask about what’s on screen, or tell Freefall what to do…"/>
              <div className="prompt-actions">
                <button className={`button mic-button ${listening ? 'listening' : ''}`} disabled={busy || listening} onClick={dictate} title="Dictate a request using local Windows speech recognition" aria-label="Dictate request">{listening ? <LoaderCircle className="spin" size={19}/> : <Mic size={19}/>} {listening ? 'Listening…' : 'Speak'}</button>
                <div className="prompt-action-buttons"><button className="button secondary" disabled={!canWatch} onClick={() => start('dry-run', 'watch')} title="Watch your screen and narrate what you are doing. Posts no actions; Esc twice stops."><Eye size={16}/> Watch</button><button className="button secondary" disabled={!canRun} onClick={() => start('dry-run')}><MessageCircle size={16}/> Ask</button><button className="button primary do-button" disabled={!canRun} onClick={() => start('drive')}><MousePointer2 size={17}/> Do it</button></div>
              </div>
            </section>
            <div className="shortcut-line"><span>{status.shortcutReady ? <><kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd> · Open or stop</> : 'Open or stop from the Freefall tray icon'}</span><span><kbd>Esc</kbd> twice · Stop</span></div>
            {!run && <div className="starter-prompts">{['Explain what’s on my screen', 'Open Notepad and write a short note', 'Help me find the setting I need'].map(text => <button className="starter-prompt" key={text} onClick={() => { setTask(text); taskInput.current?.focus(); }} disabled={busy || listening}>{text}<ArrowUpRight size={14}/></button>)}</div>}
            {run && <section className="card activity" ref={activity}><div className="section-heading"><div><div className="activity-label"><span className={`status-dot ${run.phase === 'complete' ? 'online' : active ? 'working' : ''}`}/><span>{active ? 'IN PROGRESS' : run.phase === 'complete' ? 'COMPLETE' : run.phase === 'error' ? 'NEEDS ATTENTION' : 'STOPPED'}</span></div><h2>{run.label}</h2></div>{active ? <button className="button danger" onClick={stop}><Square size={15} fill="currentColor"/> Stop</button> : <button className="icon-button" aria-label="Dismiss task result" onClick={() => setRun(null)}><X size={19}/></button>}</div>
              <div className={`run-stage ${run.phase === 'error' ? 'error-stage' : ''}`}>{active ? <LoaderCircle size={17} className="spin"/> : run.phase === 'complete' ? <CheckCircle2 size={17}/> : <CircleAlert size={17}/>} {run.stage}</div>
              {run.answers.length > 0 && <div className="answer"><span>Freefall’s response</span>{run.answers.map((answer, index) => <AnswerMarkdown key={index} text={answer} onLinkError={error => setNotice(errorText(error))}/>)}</div>}
              <button className="log-toggle" onClick={() => setShowLog(!showLog)}><Terminal size={16}/> Activity log <ChevronDown size={15} className={showLog ? 'flip' : ''}/></button>{showLog && <div className="activity-log" aria-live="polite">{run.lines.length ? run.lines.map((line, index) => <div key={index}>{line}</div>) : 'Waiting for the local client…'}</div>}
            </section>}
          </>
        )}
      </main>
      <footer className="assistant-footer"><ShieldCheck size={14}/><span>Local safety checker · Sensitive actions ask first</span><span className="footer-version">Windows preview</span></footer>
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App/>);
