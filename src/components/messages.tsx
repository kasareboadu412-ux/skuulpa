"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Loader2, MessageSquare, PenLine, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { messagesChanged } from "@/lib/use-unread";
import { cn } from "@/lib/utils";

interface Conversation {
  key: string;
  /** Parents only: who it goes to. */
  to?: string;
  /** Staff only: the pupil it is about, when it is with their main parent. */
  student_id?: string;
  thread_id: string | null;
  name: string;
  detail: string;
  last_body: string | null;
  last_at: string | null;
  unread: boolean;
  can_send: boolean;
}
interface Message { id: string; from_parent: boolean; sender_name: string | null; body: string; created_at: string }
interface Pupil { id: string; name: string; class: string }

const when = (iso: string) => {
  const d = new Date(iso);
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}, ${time}`;
};

async function getJson(url: string) {
  const res = await fetch(url);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Couldn't load messages");
  return data;
}

/** Messages between parents and school; `studentId` is set in the parent portal only. */
export function Messages({ studentId, onPickChild }: { studentId?: string; onPickChild?: (id: string) => void }) {
  const parent = studentId !== undefined;
  const base = parent ? "/api/parent/messages" : "/api/messages";
  const [list, setList] = useState<Conversation[] | null>(null);
  const [others, setOthers] = useState<Array<{ id: string; name: string }>>([]);
  const [open, setOpen] = useState<Conversation | null>(null);
  const [picking, setPicking] = useState(false);
  const [failed, setFailed] = useState(false);

  const loadList = useCallback(async () => {
    try {
      const data = await getJson(parent ? `${base}?studentId=${studentId}` : base);
      setList(data.conversations);
      setOthers(data.other_children ?? []);
      setFailed(false);
    } catch { setFailed(true); }
  }, [base, parent, studentId]);

  useEffect(() => {
    if (parent && !studentId) return;
    void loadList();
    const timer = setInterval(loadList, 30_000);
    return () => clearInterval(timer);
  }, [loadList, parent, studentId]);

  if (parent && !studentId) return <p className="py-12 text-center text-sm text-gray-500">No child is linked to your account yet.</p>;

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-gray-900">{parent ? "Messages" : "Parent messages"}</h1>
          <p className="text-sm text-gray-500">{parent ? "Write to your child's teachers or the school office." : "Private conversations with parents, in the app."}</p>
        </div>
        {!parent && <Button onClick={() => setPicking(true)}><PenLine className="mr-1 h-4 w-4" />New message</Button>}
      </div>

      {others.map((c) => (
        <button key={c.id} onClick={() => onPickChild?.(c.id)} className="block w-full rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-left text-sm text-blue-900">
          New message about {c.name}. <span className="font-medium underline">Show</span>
        </button>
      ))}

      <Card className="grid h-[calc(100dvh-15rem)] min-h-[24rem] overflow-hidden md:grid-cols-[18rem_1fr]">
        <div className={cn("min-h-0 overflow-y-auto md:block md:border-r", open && "hidden")}>
          {list === null && !failed && <Loader2 className="mx-auto mt-10 h-5 w-5 animate-spin text-gray-400" />}
          {failed && list === null && (
            <div className="p-6 text-center text-sm text-gray-500">Couldn&apos;t load messages.<br /><Button variant="outline" size="sm" className="mt-3" onClick={() => void loadList()}>Try again</Button></div>
          )}
          {list?.length === 0 && <p className="p-6 text-center text-sm text-gray-500">No messages yet. When a parent writes, it shows here.</p>}
          {list?.map((c) => (
            <button key={c.key} onClick={() => setOpen(c)} className={cn("block w-full border-b px-4 py-3 text-left hover:bg-gray-50", open?.key === c.key && "bg-blue-50 hover:bg-blue-50")}>
              <span className="flex items-baseline justify-between gap-2">
                <span className={cn("truncate text-sm text-gray-900", c.unread ? "font-bold" : "font-medium")}>{c.name}</span>
                {c.last_at && <span className="shrink-0 text-[11px] text-gray-500">{when(c.last_at)}</span>}
              </span>
              <span className="block truncate text-xs text-gray-500">{c.detail}</span>
              <span className="mt-0.5 flex items-center gap-2">
                <span className={cn("min-w-0 flex-1 truncate text-xs", c.unread ? "font-semibold text-gray-900" : "text-gray-500")}>{c.last_body ?? "No messages yet"}</span>
                {c.unread && <span className="h-2 w-2 shrink-0 rounded-full bg-blue-600"><span className="sr-only">New</span></span>}
              </span>
            </button>
          ))}
        </div>
        <div className={cn("min-h-0 min-w-0 flex-col md:flex", open ? "flex" : "hidden")}>
          {open ? (
            <Conversation
              key={open.key}
              base={base}
              studentId={studentId}
              conversation={open}
              onBack={() => setOpen(null)}
              onChanged={() => void loadList()}
            />
          ) : (
            <div className="m-auto text-center text-sm text-gray-500"><MessageSquare className="mx-auto mb-2 h-8 w-8 text-gray-300" />Choose a conversation</div>
          )}
        </div>
      </Card>

      {picking && (
        <PickPupil
          onClose={() => setPicking(false)}
          onPick={(p) => {
            setPicking(false);
            setOpen(list?.find((c) => c.student_id === p.id) ?? { key: `new-${p.id}`, student_id: p.id, thread_id: null, name: `Parent of ${p.name}`, detail: p.class, last_body: null, last_at: null, unread: false, can_send: true });
          }}
        />
      )}
    </div>
  );
}

function Conversation({ base, studentId, conversation: c, onBack, onChanged }: {
  base: string; studentId?: string; conversation: Conversation; onBack: () => void; onChanged: () => void;
}) {
  const [threadId, setThreadId] = useState(c.thread_id);
  const [messages, setMessages] = useState<Message[] | null>(c.thread_id ? null : []);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const changed = useRef(onChanged);
  useEffect(() => { changed.current = onChanged; });
  const mine = (m: Message) => m.from_parent === (studentId !== undefined);

  useEffect(() => {
    if (!threadId) return;
    let gone = false;
    let seen = "";
    const load = async () => {
      try {
        const rows = (await getJson(`${base}/${threadId}`)).messages as Message[];
        if (gone) return;
        setMessages(rows);
        setFailed(false);
        const last = rows[rows.length - 1]?.id ?? "";
        if (last !== seen) { seen = last; messagesChanged(); changed.current(); }
      } catch { if (!gone) setFailed(true); }
    };
    void load();
    const timer = setInterval(load, 10_000);
    return () => { gone = true; clearInterval(timer); };
  }, [base, threadId]);

  const lastId = messages?.[messages.length - 1]?.id;
  useEffect(() => { end.current?.scrollIntoView({ block: "nearest" }); }, [lastId]);

  const send = async () => {
    if (!text.trim() || sending) return;
    setSending(true);
    try {
      const target = studentId !== undefined ? { student_id: studentId, to: c.to } : threadId ? { thread_id: threadId } : { student_id: c.student_id };
      const res = await fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...target, body: text }) });
      const data = await res.json();
      if (!res.ok) { toast.error(data.error || "Your message was not sent"); return; }
      setText("");
      setMessages((m) => [...(m ?? []).filter((x) => x.id !== data.data.id), data.data]);
      setThreadId(data.thread_id);
      changed.current();
    } catch {
      toast.error("No connection. Your message was not sent.");
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <div className="flex items-center gap-2 border-b px-3 py-2.5">
        <Button variant="ghost" size="icon" className="md:hidden" aria-label="Back to all messages" onClick={onBack}><ArrowLeft className="h-4 w-4" /></Button>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-gray-900">{c.name}</p>
          <p className="truncate text-xs text-gray-500">{c.detail}</p>
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto bg-gray-50 p-3" aria-live="polite">
        {messages === null && !failed && <Loader2 className="mx-auto mt-6 h-5 w-5 animate-spin text-gray-400" />}
        {messages === null && failed && <p className="mt-6 text-center text-sm text-gray-500">Couldn&apos;t load this conversation. Trying again shortly.</p>}
        {messages?.length === 0 && <p className="mt-6 text-center text-sm text-gray-500">No messages yet. Write the first one below.</p>}
        {messages?.map((m) => (
          <div key={m.id} className={cn("max-w-[85%] w-fit rounded-2xl px-3 py-2 text-sm", mine(m) ? "ml-auto bg-blue-600 text-white" : "border bg-white text-gray-900")}>
            {!m.from_parent && m.sender_name && <p className={cn("text-xs font-semibold", mine(m) ? "text-blue-100" : "text-blue-700")}>{m.sender_name}</p>}
            <p className="whitespace-pre-wrap break-words">{m.body}</p>
            <p className={cn("mt-0.5 text-right text-[11px]", mine(m) ? "text-blue-100" : "text-gray-500")}>{when(m.created_at)}</p>
          </div>
        ))}
        <div ref={end} />
      </div>
      {c.can_send ? (
        <form className="flex items-end gap-2 border-t p-3" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <textarea
            aria-label="Message" placeholder="Write a message" rows={2} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)}
            className="min-w-0 flex-1 resize-none rounded-md border border-gray-300 px-3 py-2 text-base focus:outline-none focus:ring-2 focus:ring-blue-500 md:text-sm"
          />
          <Button type="submit" aria-label="Send" disabled={!text.trim() || sending}>{sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}</Button>
        </form>
      ) : (
        <p className="border-t p-3 text-center text-sm text-gray-500">You can read this conversation but not add to it.</p>
      )}
    </>
  );
}

function PickPupil({ onPick, onClose }: { onPick: (p: Pupil) => void; onClose: () => void }) {
  const [pupils, setPupils] = useState<Pupil[] | null>(null);
  const [search, setSearch] = useState("");
  useEffect(() => {
    getJson("/api/messages?pupils=1").then((d) => setPupils(d.pupils)).catch((e) => { toast.error(e.message); onClose(); });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const q = search.trim().toLowerCase();
  const found = (pupils ?? []).filter((p) => `${p.name} ${p.class}`.toLowerCase().includes(q));
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <Card role="dialog" aria-modal="true" aria-label="New message" className="flex max-h-[80dvh] w-full max-w-md flex-col gap-3 p-5">
        <h2 className="font-semibold text-gray-900">Whose parent do you want to write to?</h2>
        <Input autoFocus aria-label="Find a pupil" placeholder="Pupil's name or class" value={search} onChange={(e) => setSearch(e.target.value)} />
        <div className="min-h-[8rem] flex-1 overflow-y-auto rounded-md border">
          {pupils === null && <Loader2 className="mx-auto mt-6 h-5 w-5 animate-spin text-gray-400" />}
          {pupils && found.length === 0 && <p className="p-4 text-center text-sm text-gray-500">{pupils.length ? "No pupil matches." : "No pupils in your classes yet."}</p>}
          {found.slice(0, 50).map((p) => (
            <button key={p.id} onClick={() => onPick(p)} className="flex w-full justify-between gap-3 border-b px-3 py-2.5 text-left text-sm last:border-0 hover:bg-gray-50">
              <span className="font-medium text-gray-900">{p.name}</span><span className="text-gray-500">{p.class}</span>
            </button>
          ))}
          {found.length > 50 && <p className="p-3 text-center text-xs text-gray-500">Showing 50 of {found.length}. Type a name to narrow it down.</p>}
        </div>
        <Button variant="outline" className="self-end" onClick={onClose}>Cancel</Button>
      </Card>
    </div>
  );
}
