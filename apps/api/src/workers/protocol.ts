/** What the pool sends a worker. Both ends are ours, so messages are typed, not validated. */
export const INBOUND = ['init', 'fold', 'cancel', 'close'] as const;

/** What a worker sends back. `online` means its handler is installed (a message sent before it is lost). */
export const OUTBOUND = [
	'online',
	'ready',
	'failed',
	'started',
	'unreadable',
	'done',
	'error',
	'closed',
] as const;
