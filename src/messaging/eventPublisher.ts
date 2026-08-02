import amqp, { Channel, ChannelModel } from "amqplib";
import { PAYMENTS_EXCHANGE } from "./events";

/**
 * Abstração sobre "publicar um evento", no mesmo espírito de `IPaymentRepository`:
 * `PaymentService` depende desta interface, não da implementação concreta com amqplib —
 * é o que permite o teste unitário trocar por um fake em memória, sem broker real.
 */
export interface IEventPublisher {
  publish(routingKey: string, event: unknown): Promise<void>;
}

/**
 * Implementação real com `amqplib`. Conecta sob demanda (na primeira publicação) e
 * reaproveita a mesma conexão/canal nas chamadas seguintes — abrir uma conexão TCP nova
 * por request seria um desperdício e um gargalo.
 *
 * Exchange do tipo **topic**, não fanout: a arquitetura final da spec tem 3
 * consumidores diferentes (Fraude, Reembolsos, Notificações) no mesmo broker, cada um
 * reagindo a um tipo de evento diferente (`payment.created`, `payment.refunded`, etc.).
 * Topic permite que cada consumidor faça bind só na routing key que importa pra ele;
 * fanout entregaria tudo pra todo mundo sem essa seletividade.
 */
export class RabbitMqEventPublisher implements IEventPublisher {
  private connectionPromise: Promise<{ connection: ChannelModel; channel: Channel }> | null =
    null;

  constructor(private readonly url: string) {}

  private async getChannel(): Promise<Channel> {
    if (!this.connectionPromise) {
      this.connectionPromise = (async () => {
        const connection = await amqp.connect(this.url);
        const channel = await connection.createChannel();
        await channel.assertExchange(PAYMENTS_EXCHANGE, "topic", { durable: true });
        return { connection, channel };
      })();
    }
    const { channel } = await this.connectionPromise;
    return channel;
  }

  async publish(routingKey: string, event: unknown): Promise<void> {
    const channel = await this.getChannel();
    const payload = Buffer.from(JSON.stringify(event));
    // `persistent: true` marca a mensagem pra ser gravada em disco pelo RabbitMQ, não só
    // mantida em memória — sem isso, um restart do broker perderia mensagens que ainda
    // não tinham sido entregues, mesmo com fila durável.
    channel.publish(PAYMENTS_EXCHANGE, routingKey, payload, { persistent: true });
  }
}
