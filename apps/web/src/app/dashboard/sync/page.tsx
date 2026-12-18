'use client';

import { RequireWorkspace } from '@/components/dashboard/require-workspace';
import { type ApiError, api } from '@/lib/api';
import { Button } from '@impacto/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@impacto/ui/card';
import { useMutation } from '@tanstack/react-query';
import { Loader2, Radio } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

type ChannexIframeTokenResponse = {
  data: {
    token: string;
    propertyId: string;
    iframeBaseUrl: string;
  };
};

type ChannelIframeCardProps = {
  channelCode: 'BDC' | 'ABB';
  description: string;
  emoji: string;
  name: string;
};

function buildChannexExchangeUrl({
  token,
  propertyId,
  iframeBaseUrl,
  channelCode,
}: ChannexIframeTokenResponse['data'] & { channelCode: ChannelIframeCardProps['channelCode'] }) {
  const url = new URL('/auth/exchange', iframeBaseUrl);
  url.searchParams.set('oauth_session_key', token);
  url.searchParams.set('app_mode', 'headless');
  url.searchParams.set('redirect_to', '/channels');
  url.searchParams.set('property_id', propertyId);
  url.searchParams.set('channels', channelCode);
  return url.toString();
}

export default function SyncPage() {
  return <RequireWorkspace>{() => <SyncView />}</RequireWorkspace>;
}

function SyncView() {
  return (
    <div className="mx-auto max-w-3xl space-y-8 px-6 py-8">
      <header>
        <h1 className="flex items-center gap-2 text-3xl font-semibold tracking-tight">
          <Radio className="size-7" aria-hidden="true" />
          Conectar canales
        </h1>
        <p className="text-sm text-muted-foreground">
          Conectá tus canales de reservas, comunicación y cobro para automatizar tu alojamiento.
        </p>
      </header>

      {/* Canales de reservas */}
      <section className="space-y-3">
        <div>
          <h2 className="text-lg font-semibold">Canales de reservas</h2>
          <p className="text-sm text-muted-foreground">
            Sincronizá tu calendario para evitar el doble booking. Las reservas se actualizan en
            tiempo real.
          </p>
        </div>
        <BookingComCard />
        <AirbnbCard />
      </section>

      {/* Canal de comunicación */}
      <section className="space-y-3">
        <div>
          <h2 className="text-lg font-semibold">Canal de comunicación</h2>
          <p className="text-sm text-muted-foreground">
            El bot responde consultas automáticamente y guía al cliente hasta confirmar la reserva.
          </p>
        </div>
        <ComingSoonCard
          emoji="💬"
          name="WhatsApp Business"
          description="El bot responde preguntas frecuentes, verifica disponibilidad y genera links de pago automáticamente."
        />
      </section>

      {/* Métodos de cobro */}
      <section className="space-y-3">
        <div>
          <h2 className="text-lg font-semibold">Métodos de cobro</h2>
          <p className="text-sm text-muted-foreground">
            Conectá tu cuenta para recibir pagos directamente. Impacto nunca toca tu dinero.
          </p>
        </div>
        <ComingSoonCard
          emoji="💙"
          name="MercadoPago"
          description="Generá links de pago automáticos. El cliente paga directo a tu cuenta de MercadoPago."
        />
        <ComingSoonCard
          emoji="🅿️"
          name="PayPal"
          description="Alternativa internacional. Ideal para recibir pagos de turistas extranjeros."
        />
      </section>
    </div>
  );
}

function ComingSoonCard({
  emoji,
  name,
  description,
}: {
  emoji: string;
  name: string;
  description: string;
}) {
  return (
    <Card className="opacity-70">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <span className="text-2xl">{emoji}</span>
          {name}
          <span className="ml-auto rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
            Próximamente
          </span>
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <Button disabled variant="outline" size="sm">
          Conectar {name}
        </Button>
      </CardContent>
    </Card>
  );
}

function BookingComCard() {
  return (
    <ChannelIframeCard
      channelCode="BDC"
      description="Conectá Booking.com y sincronizá tus reservas con Impacto."
      emoji="🅱️"
      name="Booking.com"
    />
  );
}

function AirbnbCard() {
  return (
    <ChannelIframeCard
      channelCode="ABB"
      description="Conectá Airbnb y sincronizá tus reservas con Impacto."
      emoji="🏠"
      name="Airbnb"
    />
  );
}

function ChannelIframeCard({ channelCode, description, emoji, name }: ChannelIframeCardProps) {
  const [iframeUrl, setIframeUrl] = useState<string | null>(null);
  const tokenMutation = useMutation({
    mutationFn: () =>
      api<ChannexIframeTokenResponse>('/api/sync/channex/iframe-token', { method: 'POST' }),
    onSuccess: ({ data }) => {
      setIframeUrl(buildChannexExchangeUrl({ ...data, channelCode }));
    },
    onError: (err: ApiError) => toast.error(err.message ?? `No se pudo conectar ${name}.`),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <span className="text-2xl">{emoji}</span>
          {name}
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Button disabled={tokenMutation.isPending} onClick={() => tokenMutation.mutate()}>
          {tokenMutation.isPending && <Loader2 className="size-3 animate-spin" />}
          Conectar {name}
        </Button>
        {iframeUrl && (
          <iframe
            src={iframeUrl}
            title={`Conectar ${name} con Channex`}
            className="h-180 w-full rounded-md border bg-background"
          />
        )}
      </CardContent>
    </Card>
  );
}
