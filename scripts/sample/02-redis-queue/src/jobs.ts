/** A unit of work for the worker. */
export interface Job {
  id: string;
  kind: 'invoice' | 'payment-retry';
  payload: Record<string, unknown>;
}
