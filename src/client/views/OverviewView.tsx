import type { DashboardMetricsDTO, DiagnosticsDTO, InstanceDTO } from '../../shared/types.ts';
import { HealthStatusText, InstanceStatusText } from '../components/StatusLabel.tsx';

interface OverviewViewProps {
  metrics: DashboardMetricsDTO | null;
  diagnostics: DiagnosticsDTO | null;
  instances: InstanceDTO[];
  loading: boolean;
  onNavigate: (tab: 'instances' | 'conversations' | 'reports') => void;
}

export function OverviewView({ metrics, diagnostics, instances, loading, onNavigate }: OverviewViewProps) {
  if (loading && !metrics) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 animate-pulse" />
          ))}
        </div>
        <div className="h-64 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 animate-pulse" />
      </div>
    );
  }

  const m = metrics ?? {
    instancesTotal: 0,
    instancesConnected: 0,
    instancesDisconnected: 0,
    instancesReconnecting: 0,
    activeConversations: 0,
    messagesSent: 0,
    messagesDelivered: 0,
    messagesRead: 0,
    messagesReceived: 0,
    messagesFailed: 0,
    contactsTotal: 0,
    healthyInstances: 0,
    degradedInstances: 0,
    recentVolume: [],
  };

  const maxDayVolume = Math.max(
    1,
    ...m.recentVolume.map((d) => Math.max(d.sent, d.received, d.failed))
  );

  return (
    <div className="space-y-8">
      {/* Primary KPI Grid */}
      <section aria-label="Indicadores operacionais">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
            <div className="text-xs text-slate-500 dark:text-slate-400">Instâncias conectadas</div>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                {m.instancesConnected}
              </span>
              <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                de {m.instancesTotal} total · {m.instancesDisconnected} offline
              </span>
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
            <div className="text-xs text-slate-500 dark:text-slate-400">Conversas ativas</div>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                {m.activeConversations}
              </span>
              <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {m.contactsTotal} contatos
              </span>
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
            <div className="text-xs text-slate-500 dark:text-slate-400">Mensagens enviadas / recebidas</div>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                {m.messagesSent}
              </span>
              <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {m.messagesReceived} recebidas · {m.messagesDelivered} entregues
              </span>
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
            <div className="text-xs text-slate-500 dark:text-slate-400">Saúde e falhas</div>
            <div className="mt-2 flex items-baseline justify-between">
              <span className={`font-mono text-2xl font-semibold tabular-nums ${m.messagesFailed > 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                {m.messagesFailed}
              </span>
              <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {m.healthyInstances} saudáveis · {m.degradedInstances} degradadas
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Alerts (if any) */}
      {diagnostics && diagnostics.alerts.length > 0 && (
        <section aria-label="Alertas operacionais" className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Alertas de conexão</h2>
            <span className="text-xs text-amber-700 dark:text-amber-400 font-medium tabular-nums">
              {diagnostics.alerts.length} {diagnostics.alerts.length === 1 ? 'ocorrência' : 'ocorrências'}
            </span>
          </div>
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {diagnostics.alerts.map((alert) => (
              <div key={alert.id} className="px-5 py-3 flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-medium text-slate-900 dark:text-slate-100">{alert.title}</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{alert.detail}</div>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('instances')}
                  className="text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Verificar instância
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Two-Column Split: Instances Health + Volume Chart */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <section className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg flex flex-col">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Monitoramento das instâncias</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Estado em tempo real dos sockets Baileys</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('instances')}
              className="text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline whitespace-nowrap cursor-pointer"
            >
              Gerenciar instâncias
            </button>
          </div>

          {instances.length === 0 ? (
            <div className="p-8 text-center my-auto">
              <p className="text-sm text-slate-600 dark:text-slate-400">Nenhuma instância WhatsApp cadastrada ainda.</p>
              <button
                type="button"
                onClick={() => onNavigate('instances')}
                className="mt-4 px-4 py-2 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white transition-colors cursor-pointer"
              >
                Criar primeira instância
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 px-5 font-medium">Instância</th>
                    <th className="py-2.5 px-4 font-medium">Número</th>
                    <th className="py-2.5 px-4 font-medium">Status</th>
                    <th className="py-2.5 px-4 font-medium">Saúde</th>
                    <th className="py-2.5 px-5 font-medium text-right">Reconexões</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
                  {instances.map((inst) => (
                    <tr key={inst.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors">
                      <td className="py-3 px-5 font-medium text-slate-900 dark:text-slate-100">{inst.name}</td>
                      <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
                        {inst.phoneNumber || 'Não pareado'}
                      </td>
                      <td className="py-3 px-4">
                        <InstanceStatusText status={inst.status} />
                      </td>
                      <td className="py-3 px-4">
                        <HealthStatusText health={inst.healthStatus} />
                      </td>
                      <td className="py-3 px-5 text-right font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
                        {inst.reconnectAttempts}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg flex flex-col">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Tráfego recente</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Enviadas vs. recebidas por dia</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('reports')}
              className="text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline whitespace-nowrap cursor-pointer"
            >
              Ver relatórios
            </button>
          </div>

          <div className="p-5 flex-1 flex flex-col justify-end">
            {m.recentVolume.length === 0 ? (
              <div className="text-center py-8 text-xs text-slate-500 dark:text-slate-400">
                Sem tráfego de mensagens registrado até o momento.
              </div>
            ) : (
              <div className="space-y-3">
                {m.recentVolume.map((day) => (
                  <div key={day.date} className="space-y-1">
                    <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
                      <span className="font-mono tabular-nums">{day.date}</span>
                      <span className="font-mono tabular-nums">
                        {day.sent} env · {day.received} rec{day.failed > 0 ? ` · ${day.failed} falhas` : ''}
                      </span>
                    </div>
                    <div className="h-2 bg-slate-100 dark:bg-slate-800 rounded overflow-hidden flex gap-0.5">
                      <div
                        className="bg-emerald-600 dark:bg-emerald-500 h-full transition-all"
                        style={{ width: `${Math.round((day.sent / maxDayVolume) * 100)}%` }}
                      />
                      <div
                        className="bg-slate-400 dark:bg-slate-500 h-full transition-all"
                        style={{ width: `${Math.round((day.received / maxDayVolume) * 100)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
