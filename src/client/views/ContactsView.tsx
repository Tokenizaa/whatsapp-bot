import { useEffect, useState, type FormEvent } from 'react';
import { MessageSquare, Plus, Search, X } from 'lucide-react';
import type { ContactDTO, ConversationDTO, InstanceDTO, UserDTO } from '../../shared/types.ts';
import { api } from '../api.ts';

interface ContactsViewProps {
  instances: InstanceDTO[];
  currentUser: UserDTO;
  onOpenConversation: (conversationId: string) => void;
}

export function ContactsView({ instances, currentUser, onOpenConversation }: ContactsViewProps) {
  const [contacts, setContacts] = useState<ContactDTO[]>([]);
  const [search, setSearch] = useState('');
  const [filterInstanceId, setFilterInstanceId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [formInstanceId, setFormInstanceId] = useState(instances[0]?.id || '');
  const [formPhone, setFormPhone] = useState('');
  const [formName, setFormName] = useState('');
  const [formNotes, setFormNotes] = useState('');
  const [formTags, setFormTags] = useState('');

  const [editing, setEditing] = useState<ContactDTO | null>(null);

  const canOperate = currentUser.role !== 'viewer';

  const fetchContacts = async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (filterInstanceId) qs.set('instanceId', filterInstanceId);
      if (search.trim()) qs.set('search', search.trim());
      const res = await api.request<{ contacts: ContactDTO[] }>(`/api/contacts?${qs.toString()}`);
      setContacts(res.contacts);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar contatos.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchContacts();
    }, 150);
    return () => clearTimeout(timer);
  }, [search, filterInstanceId]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    const targetInst = formInstanceId || instances[0]?.id;
    if (!targetInst) return;
    setError(null);
    try {
      await api.request('/api/contacts', {
        method: 'POST',
        body: JSON.stringify({
          instanceId: targetInst,
          phoneOrJid: formPhone.trim(),
          name: formName.trim(),
          notes: formNotes.trim() || undefined,
          tags: formTags
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean),
        }),
      });
      setShowCreate(false);
      setFormPhone('');
      setFormName('');
      setFormNotes('');
      setFormTags('');
      await fetchContacts();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar contato.');
    }
  };

  const handleUpdate = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setError(null);
    try {
      await api.request(`/api/contacts/${editing.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editing.name || null,
          notes: editing.notes || null,
          tags: editing.tags,
        }),
      });
      setEditing(null);
      await fetchContacts();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar contato.');
    }
  };

  const startChatWithContact = async (contact: ContactDTO) => {
    try {
      const res = await api.request<{ conversation: ConversationDTO }>('/api/conversations/start', {
        method: 'POST',
        body: JSON.stringify({
          instanceId: contact.instanceId,
          to: contact.canonicalJid,
          name: contact.name || contact.pushName || undefined,
        }),
      });
      onOpenConversation(res.conversation.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao abrir conversa.');
    }
  };

  return (
    <div className="space-y-6">
      {/* Search & Action Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Pesquisar por nome, telefone ou JID..."
            className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-600/30"
          />
        </div>
        <select
          value={filterInstanceId}
          onChange={(e) => setFilterInstanceId(e.target.value)}
          aria-label="Filtrar contatos por instância"
          className="px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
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
              setFormInstanceId(filterInstanceId || instances[0]?.id || '');
              setShowCreate(true);
            }}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Novo contato</span>
          </button>
        )}
      </div>

      {error && (
        <div role="alert" className="p-3 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {/* Contacts Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">Carregando contatos...</div>
        ) : contacts.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
            Nenhum contato registrado ainda. Contatos sincronizados ou adicionados aparecerão aqui.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-5 font-medium">Nome</th>
                  <th className="py-3 px-4 font-medium">Telefone / JID</th>
                  <th className="py-3 px-4 font-medium">Instância</th>
                  <th className="py-3 px-4 font-medium">Tags</th>
                  <th className="py-3 px-5 font-medium text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
                {contacts.map((c) => {
                  const instName = instances.find((i) => i.id === c.instanceId)?.name || '—';
                  return (
                    <tr key={c.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-3 px-5">
                        <div className="font-medium text-slate-900 dark:text-slate-100">
                          {c.name || c.pushName || c.phoneNumber || c.canonicalJid}
                        </div>
                        {c.notes && <div className="text-xs text-slate-500 truncate max-w-xs">{c.notes}</div>}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-600 dark:text-slate-400">
                        <div>{c.phoneNumber || '—'}</div>
                        <div className="text-[11px] text-slate-400">{c.canonicalJid}</div>
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-400">{instName}</td>
                      <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-400">
                        {c.tags.length > 0 ? c.tags.join(' · ') : '—'}
                      </td>
                      <td className="py-3 px-5 text-right">
                        <div className="inline-flex items-center gap-2">
                          {canOperate && (
                            <>
                              <button
                                type="button"
                                onClick={() => setEditing(c)}
                                className="px-2.5 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                              >
                                Editar
                              </button>
                              <button
                                type="button"
                                onClick={() => startChatWithContact(c)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer"
                              >
                                <MessageSquare className="w-3.5 h-3.5" />
                                <span>Conversar</span>
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create Contact Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl max-w-md w-full p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-semibold">Cadastrar contato</h3>
              <button type="button" onClick={() => setShowCreate(false)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreate} className="space-y-4">
              <div>
                <label className="block text-xs font-medium mb-1">Instância</label>
                <select
                  value={formInstanceId}
                  onChange={(e) => setFormInstanceId(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  {instances.map((i) => (
                    <option key={i.id} value={i.id}>{i.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Telefone (E.164) ou JID</label>
                <input
                  type="text"
                  required
                  value={formPhone}
                  onChange={(e) => setFormPhone(e.target.value)}
                  placeholder="5511999998888"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Nome</label>
                <input
                  type="text"
                  required
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="Nome do contato"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Tags (separadas por vírgula)</label>
                <input
                  type="text"
                  value={formTags}
                  onChange={(e) => setFormTags(e.target.value)}
                  placeholder="vip, comercial"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Observações</label>
                <textarea
                  value={formNotes}
                  onChange={(e) => setFormNotes(e.target.value)}
                  rows={2}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setShowCreate(false)} className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer">Cancelar</button>
                <button type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer">Salvar contato</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Contact Modal */}
      {editing && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl max-w-md w-full p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-semibold">Editar contato</h3>
              <button type="button" onClick={() => setEditing(null)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleUpdate} className="space-y-4">
              <div>
                <label className="block text-xs font-medium mb-1">Nome</label>
                <input
                  type="text"
                  value={editing.name || ''}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Tags (vírgula)</label>
                <input
                  type="text"
                  value={editing.tags.join(', ')}
                  onChange={(e) =>
                    setEditing({
                      ...editing,
                      tags: e.target.value.split(',').map((t) => t.trim()).filter(Boolean),
                    })
                  }
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Observações</label>
                <textarea
                  value={editing.notes || ''}
                  onChange={(e) => setEditing({ ...editing, notes: e.target.value })}
                  rows={3}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setEditing(null)} className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer">Cancelar</button>
                <button type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer">Atualizar</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
