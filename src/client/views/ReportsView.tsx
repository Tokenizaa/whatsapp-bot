import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api } from '../api.ts';
import { InstanceStatusText } from '../components/StatusLabel.tsx';
import type { InstanceStatus } from '../../shared/types.ts';

interface ReportSummary {
  byInstance: Array<{
    instanceId: string;
    instanceName: string;
    status: InstanceStatus;
    totalMessages: number;
    sent: number;
    delivered: number;
    read: number;
    received: number;
    failed: number;
  }>;
  statusBreakdown: Array<{ status: string; count: number }>;
}

export function ReportsView() {
  const [data, setData] = useState<ReportSummary | null>(null);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.request<ReportSummary>('/api/reports/summary');
      setData(res);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Relatório operacional de entregas
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Consolidado real por instância com base em confirmações do servidor e recibos de leitura.
          </p>
        </div>
        <button
          type="button"
          onClick={load}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Atualizar</span>
        </button>
      </div>

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">Calculando métricas...</div>
        ) : !data || data.byInstance.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            Nenhuma instância disponível para gerar relatório.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-5 font-medium">Instância</th>
                  <th className="py-3 px-4 font-medium">Estado</th>
                  <th className="py-3 px-4 font-medium text-right">Enviadas</th>
                  <th className="py-3 px-4 font-medium text-right">Entregues</th>
                  <th className="py-3 px-4 font-medium text-right">Lidas</th>
                  <th className="py-3 px-4 font-medium text-right">Recebidas</th>
                  <th className="py-3 px-4 font-medium text-right">Falhas</th>
                  <th className="py-3 px-5 font-medium text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
                {data.byInstance.map((row) => (
                  <tr key={row.instanceId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-3 px-5 font-medium text-slate-900 dark:text-slate-100">{row.instanceName}</td>
                    <td className="py-3 px-4">
                      <InstanceStatusText status={row.status} />
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">{row.sent ?? 0}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">{row.delivered ?? 0}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">{row.read ?? 0}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">{row.received ?? 0}</td>
                    <td className={`py-3 px-4 text-right font-mono tabular-nums ${(row.failed ?? 0) > 0 ? 'text-red-600 dark:text-red-400' : ''}`}>
                      {row.failed ?? 0}
                    </td>
                    <td className="py-3 px-5 text-right font-mono font-semibold tabular-nums">{row.totalMessages ?? 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {data && data.statusBreakdown.length > 0 && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-3">
            Distribuição por estado da máquina de mensagens
          </h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
            {data.statusBreakdown.map((item) => (
              <div key={item.status} className="border border-slate-200 dark:border-slate-800 rounded-md p-3">
                <div className="text-xs font-mono text-slate-500 dark:text-slate-400">{item.status}</div>
                <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {item.count}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
