import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Archive,
  ArrowLeft,
  FileText,
  Info,
  Paperclip,
  Plus,
  Search,
  Send,
  X,
} from 'lucide-react';
import type {
  ConversationDTO,
  InstanceDTO,
  MessageDTO,
  MessageTransitionDTO,
  UserDTO,
} from '../../shared/types.ts';
import { api } from '../api.ts';
import { MessageStatusTick } from '../components/StatusLabel.tsx';

interface ConversationsViewProps {
  instances: InstanceDTO[];
  conversations: ConversationDTO[];
  selectedConversationId: string | null;
  onSelectConversation: (id: string | null) => void;
  onConversationsRefresh: (opts?: { instanceId?: string; search?: string }) => Promise<void>;
  messagesByConversation: Record<string, MessageDTO[]>;
  onMessagesLoaded: (conversationId: string, messages: MessageDTO[]) => void;
  currentUser: UserDTO;
}

function AuthenticatedMedia({
  url,
  mime,
  name,
  type,
}: {
  url: string;
  mime: string | null;
  name: string | null;
  type: MessageDTO['messageType'];
}) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let created: string | null = null;
    api
      .fetchBlobUrl(url)
      .then((resUrl) => {
        if (active) {
          created = resUrl;
          setBlobUrl(resUrl);
        } else {
          URL.revokeObjectURL(resUrl);
        }
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [url]);

  if (failed) {
    return (
      <div className="text-xs text-red-500 py-1">
        Não foi possível carregar o anexo ({name || 'arquivo'}).
      </div>
    );
  }

  if (!blobUrl) {
    return <div className="text-xs opacity-70 py-1">Carregando anexo...</div>;
  }

  if (type === 'image' || type === 'sticker' || mime?.startsWith('image/')) {
    return (
      <img
        src={blobUrl}
        alt={name || 'Imagem anexada'}
        className="max-w-full max-h-64 rounded-md object-contain mb-1.5"
      />
    );
  }

  if (type === 'video' || mime?.startsWith('video/')) {
    return <video src={blobUrl} controls className="max-w-full max-h-64 rounded-md mb-1.5" />;
  }

  if (type === 'audio' || mime?.startsWith('audio/')) {
    return <audio src={blobUrl} controls className="max-w-full mb-1.5" />;
  }

  return (
    <a
      href={blobUrl}
      download={name || 'documento'}
      className="inline-flex items-center gap-2 px-3 py-2 rounded-md bg-black/5 dark:bg-white/10 text-xs font-medium hover:underline mb-1.5"
    >
      <FileText className="w-4 h-4 shrink-0" />
      <span className="truncate max-w-[200px]">{name || 'Baixar arquivo'}</span>
    </a>
  );
}

export function ConversationsView({
  instances,
  conversations,
  selectedConversationId,
  onSelectConversation,
  onConversationsRefresh,
  messagesByConversation,
  onMessagesLoaded,
  currentUser,
}: ConversationsViewProps) {
  const [filterInstanceId, setFilterInstanceId] = useState<string>('');
  const [search, setSearch] = useState('');
  const [text, setText] = useState('');
  const [attachment, setAttachment] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showStartModal, setShowStartModal] = useState(false);
  const [startInstanceId, setStartInstanceId] = useState('');
  const [startPhone, setStartPhone] = useState('');
  const [startName, setStartName] = useState('');

  const [inspectedMessage, setInspectedMessage] = useState<MessageDTO | null>(null);
  const [transitions, setTransitions] = useState<MessageTransitionDTO[]>([]);
  const [loadingTransitions, setLoadingTransitions] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const canOperate = currentUser.role !== 'viewer';
  const activeConversation = conversations.find((c) => c.id === selectedConversationId) ?? null;
  const activeMessages = activeConversation ? messagesByConversation[activeConversation.id] ?? [] : [];
  const activeInstance = activeConversation
    ? instances.find((i) => i.id === activeConversation.instanceId) ?? null
    : null;

  useEffect(() => {
    const timer = setTimeout(() => {
      void onConversationsRefresh({
        instanceId: filterInstanceId || undefined,
        search: search.trim() || undefined,
      });
    }, 150);
    return () => clearTimeout(timer);
  }, [filterInstanceId, search, onConversationsRefresh]);

  useEffect(() => {
    if (!selectedConversationId) return;
    let active = true;
    api
      .request<{ messages: MessageDTO[] }>(`/api/conversations/${selectedConversationId}/messages`)
      .then((res) => {
        if (active) {
          onMessagesLoaded(selectedConversationId, res.messages);
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Erro ao carregar mensagens.');
      });

    void api.request(`/api/conversations/${selectedConversationId}/read`, { method: 'POST' }).catch(() => undefined);

    return () => {
      active = false;
    };
  }, [selectedConversationId, onMessagesLoaded]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeMessages.length, selectedConversationId]);

  const handleSend = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeConversation || !canOperate) return;
    if (!text.trim() && !attachment) return;

    setSending(true);
    setError(null);
    try {
      const formData = new FormData();
      formData.append('to', activeConversation.remoteJid);
      if (text.trim()) formData.append('text', text.trim());
      if (attachment) formData.append('file', attachment);

      const res = await api.request<{ message: MessageDTO }>(
        `/api/instances/${activeConversation.instanceId}/messages`,
        { method: 'POST', body: formData }
      );

      setText('');
      setAttachment(null);
      if (fileInputRef.current) fileInputRef.current.value = '';

      const currentList = messagesByConversation[activeConversation.id] ?? [];
      if (!currentList.some((m) => m.id === res.message.id)) {
        onMessagesLoaded(activeConversation.id, [...currentList, res.message]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao enviar mensagem.');
    } finally {
      setSending(false);
    }
  };

  const handleStartConversation = async (e: FormEvent) => {
    e.preventDefault();
    const targetInstId = startInstanceId || instances[0]?.id;
    if (!targetInstId || !startPhone.trim()) return;
    setError(null);
    try {
      const res = await api.request<{ conversation: ConversationDTO }>('/api/conversations/start', {
        method: 'POST',
        body: JSON.stringify({
          instanceId: targetInstId,
          to: startPhone.trim(),
          name: startName.trim() || undefined,
        }),
      });
      setShowStartModal(false);
      setStartPhone('');
      setStartName('');
      await onConversationsRefresh({ instanceId: filterInstanceId || undefined, search: search.trim() || undefined });
      onSelectConversation(res.conversation.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível iniciar a conversa.');
    }
  };

  const handleArchive = async (convId: string) => {
    try {
      await api.request(`/api/conversations/${convId}/archive`, {
        method: 'POST',
        body: JSON.stringify({ archived: true }),
      });
      if (selectedConversationId === convId) {
        onSelectConversation(null);
      }
      await onConversationsRefresh({ instanceId: filterInstanceId || undefined, search: search.trim() || undefined });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao arquivar conversa.');
    }
  };

  const inspectTransitions = async (msg: MessageDTO) => {
    setInspectedMessage(msg);
    setLoadingTransitions(true);
    try {
      const res = await api.request<{ transitions: MessageTransitionDTO[] }>(`/api/messages/${msg.id}/transitions`);
      setTransitions(res.transitions);
    } catch {
      setTransitions([]);
    } finally {
      setLoadingTransitions(false);
    }
  };

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden flex h-[calc(100vh-140px)] min-h-[540px]">
      {/* Left Pane: Conversation List */}
      <aside
        className={`w-full md:w-80 lg:w-96 border-r border-slate-200 dark:border-slate-800 flex flex-col shrink-0 ${
          selectedConversationId ? 'hidden md:flex' : 'flex'
        }`}
      >
        <div className="p-3.5 border-b border-slate-200 dark:border-slate-800 space-y-2.5">
          <div className="flex items-center gap-2">
            <select
              value={filterInstanceId}
              onChange={(e) => setFilterInstanceId(e.target.value)}
              aria-label="Filtrar por instância"
              className="flex-1 px-2.5 py-1.5 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-600/30"
            >
              <option value="">Todas as instâncias</option>
              {instances.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </select>
            {canOperate && instances.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setStartInstanceId(filterInstanceId || instances[0]?.id || '');
                  setShowStartModal(true);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md bg-emerald-600 hover:bg-emerald-700 text-white whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Nova</span>
              </button>
            )}
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar contato, número ou texto..."
              className="w-full pl-8 pr-3 py-1.5 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-600/30"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800">
          {conversations.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
              Nenhuma conversa encontrada. Conecte uma instância ou clique em "Nova" para iniciar.
            </div>
          ) : (
            conversations.map((conv) => {
              const active = conv.id === selectedConversationId;
              return (
                <button
                  key={conv.id}
                  type="button"
                  onClick={() => onSelectConversation(conv.id)}
                  className={`w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                    active
                      ? 'bg-emerald-50/70 dark:bg-emerald-950/30'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                      {conv.title}
                    </span>
                    <span className="text-[11px] font-mono tabular-nums text-slate-400 shrink-0">
                      {conv.lastMessageAt ? new Date(conv.lastMessageAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : ''}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <span className="text-xs text-slate-500 dark:text-slate-400 truncate">
                      {conv.lastMessagePreview || conv.remoteJid}
                    </span>
                    {conv.unreadCount > 0 && (
                      <span className="font-mono text-[11px] font-semibold tabular-nums text-emerald-700 dark:text-emerald-400 shrink-0">
                        {conv.unreadCount}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-400 truncate">
                    {conv.instanceName || 'Instância'} · {conv.phoneNumber || conv.remoteJid}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Right Pane: Thread */}
      <section
        className={`flex-1 flex flex-col min-w-0 ${
          !selectedConversationId ? 'hidden md:flex' : 'flex'
        }`}
      >
        {!activeConversation ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              Selecione uma conversa para visualizar o histórico
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-sm">
              Mensagens recebidas, confirmações de entrega e leitura são atualizadas em tempo real via WebSocket.
            </p>
          </div>
        ) : (
          <>
            {/* Thread Header */}
            <header className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  type="button"
                  onClick={() => onSelectConversation(null)}
                  className="md:hidden p-1.5 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 cursor-pointer"
                  aria-label="Voltar para conversas"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {activeConversation.title}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                    <span className="font-mono">{activeConversation.remoteJid}</span>
                    <span aria-hidden="true"> · </span>
                    <span>{activeConversation.instanceName}</span>
                    {activeInstance && (
                      <>
                        <span aria-hidden="true"> · </span>
                        <span className={activeInstance.status === 'connected' ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
                          {activeInstance.status === 'connected' ? 'Instância online' : `Instância ${activeInstance.status}`}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {canOperate && (
                <button
                  type="button"
                  onClick={() => handleArchive(activeConversation.id)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Archive className="w-3.5 h-3.5" />
                  <span>Arquivar</span>
                </button>
              )}
            </header>

            {error && (
              <div className="px-4 py-2 bg-red-50 dark:bg-red-950/50 border-b border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 flex items-center justify-between">
                <span>{error}</span>
                <button type="button" onClick={() => setError(null)} className="cursor-pointer">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Messages Scroll */}
            <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50/70 dark:bg-slate-950/60">
              {activeMessages.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-500 dark:text-slate-400">
                  Sem mensagens nesta conversa ainda.
                </div>
              ) : (
                activeMessages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${msg.fromMe ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`max-w-[78%] rounded-lg px-3.5 py-2.5 border ${
                        msg.fromMe
                          ? 'bg-emerald-600 text-white border-emerald-700 dark:bg-emerald-700 dark:border-emerald-600'
                          : 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border-slate-200 dark:border-slate-800'
                      }`}
                    >
                      {msg.mediaUrl && (
                        <AuthenticatedMedia
                          url={msg.mediaUrl}
                          mime={msg.mediaMime}
                          name={msg.mediaName}
                          type={msg.messageType}
                        />
                      )}
                      {msg.body && (
                        <p className="text-sm whitespace-pre-wrap break-words leading-relaxed">{msg.body}</p>
                      )}
                      {msg.status === 'failed' && msg.failureReason && (
                        <p className="mt-1 text-[11px] text-red-100 bg-red-900/40 px-2 py-1 rounded">
                          Falha: {msg.failureReason}
                        </p>
                      )}
                      <div
                        className={`mt-1.5 flex items-center justify-end gap-1.5 text-[11px] font-mono tabular-nums ${
                          msg.fromMe ? 'text-emerald-100' : 'text-slate-400'
                        }`}
                      >
                        <span>
                          {new Date(msg.timestampMs).toLocaleTimeString('pt-BR', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                        {msg.fromMe && (
                          <button
                            type="button"
                            onClick={() => inspectTransitions(msg)}
                            className="inline-flex items-center gap-0.5 hover:opacity-80 cursor-pointer"
                            title="Inspecionar trilha de estados e evidências"
                          >
                            <MessageStatusTick status={msg.status} fromMe={msg.fromMe} />
                            <Info className="w-3 h-3 opacity-70" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ))
              )}
              <div ref={messagesEndRef} />
            </div>

            {/* Composer */}
            {canOperate ? (
              <form
                onSubmit={handleSend}
                className="p-3 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2"
              >
                {attachment && (
                  <div className="flex items-center justify-between px-3 py-1.5 rounded-md bg-slate-100 dark:bg-slate-800 text-xs">
                    <span className="truncate font-mono">{attachment.name}</span>
                    <button
                      type="button"
                      onClick={() => {
                        setAttachment(null);
                        if (fileInputRef.current) fileInputRef.current.value = '';
                      }}
                      className="text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    onChange={(e) => setAttachment(e.target.files?.[0] ?? null)}
                    className="hidden"
                    aria-label="Anexar arquivo"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                    title="Anexar mídia ou documento"
                    aria-label="Anexar arquivo"
                  >
                    <Paperclip className="w-4 h-4" />
                  </button>
                  <input
                    type="text"
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    placeholder={
                      activeInstance?.status === 'connected'
                        ? 'Digite uma mensagem...'
                        : 'Instância offline — conecte a instância para enviar'
                    }
                    disabled={sending}
                    className="flex-1 px-3.5 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-600/30 focus:border-emerald-600"
                  />
                  <button
                    type="submit"
                    disabled={sending || (!text.trim() && !attachment)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Send className="w-4 h-4" />
                    <span>{sending ? 'Enviando...' : 'Enviar'}</span>
                  </button>
                </div>
              </form>
            ) : (
              <div className="p-3 border-t border-slate-200 dark:border-slate-800 text-center text-xs text-slate-500">
                Perfil somente leitura: envio de mensagens desabilitado.
              </div>
            )}
          </>
        )}
      </section>

      {/* Start New Conversation Modal */}
      {showStartModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl max-w-md w-full p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">Nova conversa</h3>
              <button
                type="button"
                onClick={() => setShowStartModal(false)}
                className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleStartConversation} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Instância</label>
                <select
                  value={startInstanceId}
                  onChange={(e) => setStartInstanceId(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  {instances.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name} ({i.status})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Número (DDI + DDD + Número) ou JID
                </label>
                <input
                  type="text"
                  required
                  value={startPhone}
                  onChange={(e) => setStartPhone(e.target.value)}
                  placeholder="Ex.: 5511999998888"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Nome de exibição (opcional)
                </label>
                <input
                  type="text"
                  value={startName}
                  onChange={(e) => setStartName(e.target.value)}
                  placeholder="Ex.: Carlos Eduardo"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowStartModal(false)}
                  className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer"
                >
                  Iniciar conversa
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Message Transitions Evidence Modal */}
      {inspectedMessage && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl max-w-lg w-full p-6">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Auditoria de entrega da mensagem
              </h3>
              <button
                type="button"
                onClick={() => setInspectedMessage(null)}
                className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs font-mono text-slate-500 dark:text-slate-400 space-y-1 mb-4">
              <div>ID interno: {inspectedMessage.id}</div>
              <div>ID provedor: {inspectedMessage.providerMessageId || '—'}</div>
              <div>Destinatário: {inspectedMessage.recipientJid}</div>
              <div>
                Estado atual: <MessageStatusTick status={inspectedMessage.status} fromMe={true} showLabel />
              </div>
            </div>
            <div className="border-t border-slate-200 dark:border-slate-800 pt-3 max-h-64 overflow-y-auto space-y-2.5">
              {loadingTransitions ? (
                <div className="text-xs text-slate-500">Carregando transições...</div>
              ) : transitions.length === 0 ? (
                <div className="text-xs text-slate-500">Nenhuma transição registrada.</div>
              ) : (
                transitions.map((t) => (
                  <div key={t.id} className="text-xs border border-slate-200 dark:border-slate-800 rounded-md p-2.5">
                    <div className="flex items-center justify-between font-mono">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {t.fromStatus ?? 'init'} → {t.toStatus}
                      </span>
                      <span className="text-slate-400 tabular-nums">{t.occurredAt}</span>
                    </div>
                    <div className="text-slate-600 dark:text-slate-400 mt-1">Evento: {t.sourceEvent}</div>
                    {t.failureReason && (
                      <div className="text-red-600 dark:text-red-400 mt-1">Motivo: {t.failureReason}</div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
