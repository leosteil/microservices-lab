/**
 * Estes três valores precisam bater com os equivalentes em
 * payment-gateway-api/src/messaging/events.ts (`PAYMENTS_EXCHANGE` e
 * `PAYMENT_CREATED_ROUTING_KEY`). Não existe um pacote de contrato compartilhado entre
 * os dois serviços — cada um é implantado e versionado separadamente, e um pacote
 * compartilhado seria over-engineering pro tamanho deste estudo. É uma dívida real: se
 * um lado mudar sem avisar o outro, a falha só aparece em runtime (mensagens caindo
 * numa fila errada, ou não caindo em lugar nenhum). Documentado em
 * docs/fase3-decisoes.md.
 */
export const PAYMENTS_EXCHANGE = "payments";
export const PAYMENT_CREATED_ROUTING_KEY = "payment.created";

/**
 * Fila DURÁVEL e com nome EXPLÍCITO (não anônima/exclusiva) — é o que faz o critério de
 * pronto da fase funcionar: se esta fila fosse anônima, ela deixaria de existir quando
 * este processo cair, e o RabbitMQ descartaria qualquer evento publicado nesse
 * meio-tempo (sem fila vinculada ao exchange, a mensagem não tem onde ir). Com essa
 * fila já declarada e vinculada, o RabbitMQ retém as mensagens mesmo com o consumidor
 * offline, e ele recebe tudo ao reconectar.
 */
export const NOTIFICATIONS_QUEUE = "notifications.payment-created";
