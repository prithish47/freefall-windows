import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowUpRight, Check, CheckCircle2, ChevronDown, CircleAlert, Cloud, Command,
  Eye, FlaskConical, KeyRound, LoaderCircle, MessageCircle, Mic, Monitor, MousePointer2,
  Settings, ShieldCheck, Square, Terminal, X } from 'lucide-react';
import './styles.css';

const api = window.freefall;
function errorText(error) {
  return String(error?.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');
}

function App() {
  const [page, setPage] = useState('workspace');
  const [status, setStatus] = useState({ configured: false, nativeReady: false, loading: true });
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

  async function refreshStatus() {
    try { setStatus({ ...await api.status(), loading: false }); }
    catch (error) {
      setStatus({ configured: false, nativeReady: false, loading: false });
      setNotice(errorText(error));
    }
  }

  useEffect(() => {
    if (!api) { setNotice('Open Freefall using the desktop launcher.'); return; }
    refreshStatus();
    return api.onRunEvent(event => {
      if (event.event === 'idle') { setBusy(false); return; }
      setRun(previous => {
        if (!previous) return previous;
        if (event.event === 'stage') return { ...previous, phase: 'running', stage: event.message };
        if (event.event === 'line') {
          const answer = event.message.startsWith('say: ') ? event.message.slice(5) : '';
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

  useEffect(() => {
    if (page === 'workspace' && run) activity.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    if (run?.phase === 'error') setShowLog(true);
  }, [page, run?.phase]);

  async function start(mode = 'drive', kind = 'task') {
    if (busy || listening) return;
    if (kind !== 'demo' && !status.configured) { setPage('settings'); return; }
    if (kind === 'task' && !task.trim()) return;
    const label = kind === 'demo' ? 'Offline demo' : kind === 'verify' ? 'Vision test' : task.trim();
    setRun({ label, mode, phase: 'starting', stage: kind === 'demo' ? 'Starting demo' : 'Waiting for permission', lines: [], answers: [] });
    setNotice(''); setShowLog(false); setBusy(true); setPage('workspace');
    try {
      const result = await api.start({ kind, mode, task });
      if (!result.started) { setBusy(false); setRun(null); }
    } catch (error) {
      setBusy(false);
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
      await api.saveKey(key.trim());
      setKey(''); setDiagnosis(null);
      await refreshStatus();
      setNotice('NVIDIA key saved securely.');
    } catch (error) { setNotice(errorText(error)); }
    finally { setSaving(false); }
  }

  async function diagnose() {
    setChecking(true); setNotice('');
    try { setDiagnosis(await api.diagnose()); }
    catch (error) { setNotice(errorText(error)); }
    finally { setChecking(false); }
  }

  async function stop() {
    setRun(previous => ({ ...previous, stage: 'Stopping safely…' }));
    try { await api.stop(); } catch (error) { setNotice(errorText(error)); }
  }

  const ready = status.configured && status.nativeReady;
  const active = run && ['starting', 'running'].includes(run.phase);
  const canRun = !busy && !listening && !status.loading && status.nativeReady && task.trim().length > 0;

  return (
    <div className="assistant-shell">
      <header className="assistant-header">
        <div className="brand"><div className="brand-icon"><Command size={21} strokeWidth={2.3}/></div><span>freefall<span className="brand-dot">.</span></span></div>
        <div className="header-actions"><span className="model-status"><span className={`status-dot ${ready ? 'online' : ''}`}/>{status.loading ? 'Connecting' : ready ? 'Nemotron VL' : 'Setup needed'}</span>
          <button className="icon-button" title={page === 'settings' ? 'Back to assistant' : 'Settings'} aria-label={page === 'settings' ? 'Back to assistant' : 'Settings'} onClick={() => setPage(page === 'settings' ? 'workspace' : 'settings')}>{page === 'settings' ? <X size={20}/> : <Settings size={20}/>}</button></div>
      </header>
      <main className="assistant-content">
        {notice && <div className="notice" role="status"><CircleAlert size={17}/><span>{notice}</span><button className="icon-button" aria-label="Dismiss message" onClick={() => setNotice('')}><X size={16}/></button></div>}
        {page === 'settings' ? (
          <section className="settings-page">
            <h1>Settings</h1><p className="subtitle">Your model and connection.</p>
            <div className="card settings-card">
              <div className="card-title"><div className="feature-icon"><Cloud size={22}/></div><div><h2>NVIDIA Build</h2><p>Free hosted vision</p></div><span className={`pill ${status.configured ? 'good' : ''}`}>{status.configured ? 'Key saved' : 'Setup required'}</span></div>
              <div className="model-detail"><span>Model</span><strong>Nemotron 3.5 Super VL</strong></div>
              <div className="model-detail"><span>Endpoint</span><strong>integrate.api.nvidia.com</strong></div>
              <form onSubmit={saveKey} className="key-form">
                <label htmlFor="api-key">NVIDIA API key</label>
                <div className="secret-input"><KeyRound size={17}/><input id="api-key" type="password" autoComplete="off" value={key} onChange={event => setKey(event.target.value)} placeholder={status.configured ? 'Enter a new key to replace the saved one' : 'Paste your NVIDIA Build key'}/></div>
                <p className="field-help">Stored securely for your Windows account.</p>
                <div className="settings-actions"><button type="submit" className="button primary" disabled={saving || !key.trim()}>{saving ? <LoaderCircle size={16} className="spin"/> : <Check size={16}/>} Save key</button><button type="button" className="button secondary" onClick={() => api.openNvidia()}>Get a free key <ArrowUpRight size={15}/></button></div>
              </form>
            </div>
            <div className="card settings-card"><div className="card-title"><div className="feature-icon"><FlaskConical size={22}/></div><div><h2>Connection check</h2><p>Check API authentication and vision availability using synthetic data.</p></div></div>
              <button className="button secondary" disabled={!ready || busy || checking} onClick={diagnose}>{checking ? <LoaderCircle size={16} className="spin"/> : <FlaskConical size={16}/>} Check NVIDIA</button>
              {diagnosis && <div className="diagnosis">{['text','vision'].map(name => { const item = diagnosis[name]; return <div key={name} className="diagnosis-row"><strong>{name === 'text' ? 'Text / key' : 'Vision'}</strong><span className={item.status === 200 ? 'ok' : 'warning'}>HTTP {item.status || '—'} · {item.message}</span></div>; })}</div>}
              <div className="settings-actions test-actions"><button className="button secondary" disabled={busy || !status.nativeReady} onClick={() => start('dry-run', 'demo')}>Offline demo</button><button className="button secondary" disabled={busy || !ready} onClick={() => start('dry-run', 'verify')}>Vision test</button></div>
            </div>
          </section>
        ) : (
          <>
            <div className="assistant-welcome"><div className="welcome-mark"><Eye size={33} strokeWidth={1.5}/></div><h1>What do you want to do?</h1><p className="subtitle">Tell Freefall what you need. It can read your current screen or act on it.</p></div>
            {!status.loading && !status.configured && <div className="setup-banner"><div className="setup-icon"><KeyRound size={19}/></div><div><strong>Connect NVIDIA Build</strong><p>Enable screen understanding using your free API key.</p></div><button className="button secondary" onClick={() => setPage('settings')}>Set up</button></div>}
            <section className="prompt-card card">
              <div className="prompt-status"><Monitor size={16}/><span>Current desktop</span><span className="prompt-divider"/><ShieldCheck size={15}/><span>Permission required</span></div>
              <textarea ref={taskInput} id="task" aria-label="What do you want Freefall to do?" value={task} maxLength={4000} disabled={busy || listening} onChange={event => setTask(event.target.value)} onKeyDown={event => { if (event.ctrlKey && event.key === 'Enter' && canRun) { event.preventDefault(); start('drive'); } }} placeholder="Ask about what’s on screen, or tell Freefall what to do…"/>
              <div className="prompt-actions">
                <button className={`button mic-button ${listening ? 'listening' : ''}`} disabled={busy || listening} onClick={dictate} title="Dictate a request using local Windows speech recognition" aria-label="Dictate request">{listening ? <LoaderCircle className="spin" size={19}/> : <Mic size={19}/>} {listening ? 'Listening…' : 'Speak'}</button>
                <div className="prompt-action-buttons"><button className="button secondary" disabled={!canRun} onClick={() => start('dry-run')}><MessageCircle size={16}/> Ask</button><button className="button primary do-button" disabled={!canRun} onClick={() => start('drive')}><MousePointer2 size={17}/> Do it</button></div>
              </div>
            </section>
            <div className="shortcut-line"><span>{status.shortcutReady ? <><kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd> · Open or stop</> : 'Open or stop from the Freefall tray icon'}</span><span><kbd>Esc</kbd> twice · Stop</span></div>
            {!run && <div className="starter-prompts">{['Explain what’s on my screen', 'Open Notepad and write a short note', 'Help me find the setting I need'].map(text => <button className="starter-prompt" key={text} onClick={() => { setTask(text); taskInput.current?.focus(); }} disabled={busy || listening}>{text}<ArrowUpRight size={14}/></button>)}</div>}
            {run && <section className="card activity" ref={activity}><div className="section-heading"><div><div className="activity-label"><span className={`status-dot ${run.phase === 'complete' ? 'online' : active ? 'working' : ''}`}/><span>{active ? 'IN PROGRESS' : run.phase === 'complete' ? 'COMPLETE' : run.phase === 'error' ? 'NEEDS ATTENTION' : 'STOPPED'}</span></div><h2>{run.label}</h2></div>{active ? <button className="button danger" onClick={stop}><Square size={15} fill="currentColor"/> Stop</button> : <button className="icon-button" aria-label="Dismiss task result" onClick={() => setRun(null)}><X size={19}/></button>}</div>
              <div className={`run-stage ${run.phase === 'error' ? 'error-stage' : ''}`}>{active ? <LoaderCircle size={17} className="spin"/> : run.phase === 'complete' ? <CheckCircle2 size={17}/> : <CircleAlert size={17}/>} {run.stage}</div>
              {run.answers.length > 0 && <div className="answer"><span>Freefall’s response</span>{run.answers.map((answer, index) => <p key={index}>{answer}</p>)}</div>}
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
