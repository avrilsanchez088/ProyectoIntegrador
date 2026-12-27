'use client';

import { api } from '@/lib/api';
import { Button } from '@impacto/ui/button';
import { Input } from '@impacto/ui/input';
import { Label } from '@impacto/ui/label';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';

type Account = { nickname: string | null } | null;

export default function PagosPage() {
  const client = useQueryClient();
  const { data: account } = useQuery({
    queryKey: ['payment-account'],
    queryFn: () => api<{ data: Account }>('/api/payments/account').then((r) => r.data),
  });
  const [token, setToken] = useState('');
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      await api('/api/payments/account', {
        method: 'PUT',
        json: { accessToken: token },
      });
      setToken('');
      await client.invalidateQueries({ queryKey: ['payment-account'] });
      toast.success('Mercado Pago conectado');
    } catch {
      toast.error('No se pudo conectar. Revisá el Access Token.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="max-w-md space-y-4">
      <h1 className="font-semibold text-2xl">Cobros con Mercado Pago</h1>
      <p>{account ? `Conectado: ${account.nickname ?? 'cuenta verificada'}` : 'Sin conectar'}</p>
      <div className="space-y-1">
        <Label htmlFor="token">Access Token de producción</Label>
        <Input
          id="token"
          type="password"
          autoComplete="off"
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
      </div>
      <Button onClick={save} disabled={saving || !token}>
        {saving ? 'Verificando…' : 'Guardar'}
      </Button>
    </div>
  );
}
