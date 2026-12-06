/** "just now", "2 min ago", "3 h ago", "2 days ago". */
export function ago(iso: string, now: Date): string {
	const seconds = Math.max(0, (now.getTime() - new Date(iso).getTime()) / 1000);
	if (seconds < 60) return 'just now';
	if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
	if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
	const days = Math.floor(seconds / 86_400);
	return days === 1 ? '1 day ago' : `${days} days ago`;
}

const MONTHS = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December',
];

/** An amount with its unit: "20 pages", "1 session", "done". */
export function amount(n: number, unit: string): string {
	if (unit === 'done') return n >= 1 ? 'done' : 'not done';
	const figure = Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10);
	if (unit === 'count') return figure;
	return `${figure} ${n === 1 ? unit.replace(/s$/, '') : unit}`;
}

/** "14 May", or "21 March 2028" outside `thisYear`. */
export function shortDate(iso: string, thisYear = new Date().getFullYear()): string {
	const [year, month, day] = iso.split('-').map(Number);
	const text = `${day} ${MONTHS[(month ?? 1) - 1]}`;
	return year === thisYear ? text : `${text} ${year}`;
}
