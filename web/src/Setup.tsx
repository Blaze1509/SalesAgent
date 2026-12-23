import { useCallback, useEffect, useState } from 'react';
import { api, showDay, showTime } from './api';
import { Dialog, Problem } from './ui';

interface Data { company: string; receive: boolean; send: boolean; number: { phone: string; name: string; quality: string; callback: string } | null; here: boolean; online: boolean; ai: boolean; agent: boolean; staff: number; agreed: number; lastReceived: string | null; waitingStaff: number }

/** Shows what is ready and what is still missing before clients can be served. */
export default function Setup() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [asking, setAsking] = useState(false);
  const load = useCallback(async () => { try { setData(await api<Data>('GET', '/setup')); setError(''); } catch (e) { setError((e as Error).message); } }, []);
  useEffect(() => { void load(); }, [load]);
  const point = async (on: boolean) => { setAsking(false); try { await api('POST', '/setup/webhook', { on }); await load(); } catch (e) { setError((e as Error).message); } };
  if (!data) return <Problem text={error} />;
  const { number } = data;
  const steps: [string, boolean, string][] = [
    ['App is online', data.online, data.online ? 'It has a public https address.' : 'Runs on this computer only. WhatsApp needs an online address.'],
    ['WhatsApp connection', !!number, number ? `${number.phone} ${number.name}${number.quality && number.quality !== 'UNKNOWN' ? `, quality ${number.quality.toLowerCase()}` : ''}` : data.send ? "WhatsApp doesn't accept the settings. Check the access token and phone number ID." : 'Add the META_ settings on the server.'],
    ['Staff numbers', data.staff > 0, data.staff > 0 ? `${data.staff} added. Their messages go to the CallFlow assistant.` : 'Add everyone who uses the CallFlow assistant, below. Do this before messages come here.'],
    ['CallFlow assistant', data.agent, data.agent ? data.waitingStaff ? `${data.waitingStaff} staff messages are waiting for it.` : 'Its address is set.' : 'Add CALLFLOW_AGENT_URL, or staff questions get no answer.'],
    ['Messages come here', data.here, data.here ? data.lastReceived ? `Last client message ${showDay(data.lastReceived).toLowerCase()} at ${showTime(data.lastReceived)}.` : 'No client message yet.' : 'WhatsApp still delivers to the old address.'],
    ['AI drafts', data.ai, data.ai ? 'Connected. Keep Zero Data Retention on in Groq.' : 'Add GROQ_API_KEY on the server.'],
    ['Company name', data.company !== 'whatsapp_sales', data.company === 'whatsapp_sales' ? 'Clients would see "whatsapp_sales". Set COMPANY_NAME before you send templates to Meta.' : data.company],
    ['Clients who agreed', data.agreed > 0, `${data.agreed} can get offers.`],
  ];
  return (
    <div className="page narrow">
      <header className="page-head"><h1>Setup</h1><button className="quiet" onClick={load}>Check again</button></header>
      <Problem text={error} />
      <ul className="lines">{steps.map(([name, ok, text]) => <li key={name}><span><strong>{name}</strong><small>{text}</small></span><span className={`state ${ok ? 'ok' : 'wait'}`}>{ok ? 'Ready' : 'To do'}</span>
        {name === 'Messages come here' && number && data.online && (data.here ? <button onClick={() => void point(false)}>Undo</button> : <button onClick={() => setAsking(true)}>Connect</button>)}</li>)}</ul>
      {asking && <Dialog title="Receive WhatsApp messages here?" onClose={() => setAsking(false)}>
        <p>All messages to {number!.phone} will come to this app. {data.staff ? `Messages from your ${data.staff} staff numbers are passed on to CallFlow.` : 'No staff numbers are added, so staff messages will be treated as client chats.'} {!data.agent && 'The CallFlow assistant has no address yet, so staff questions will not be answered.'}</p>
        <p className="muted">"Undo" sends messages to the old address again.</p>
        <div className="send-actions"><button onClick={() => setAsking(false)}>Cancel</button><button className="primary" onClick={() => void point(true)}>Connect</button></div>
      </Dialog>}
    </div>
  );
}
