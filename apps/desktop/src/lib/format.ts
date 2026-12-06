/** "just now", "2 min ago", "3 h ago", "2 days ago". */
export function ago(iso: string, now: Date): string {
	const seconds = Math.max(0, (now.getTime() - new Date(iso).getTime()) / 1000);
	if (seconds < 60) return 'just now';
	if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
	if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
	const days = Math.floor(seconds / 86_400);
	return days === 1 ? '1 day ago' : `${days} days ago`;
}
