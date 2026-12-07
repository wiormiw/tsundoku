// A hash router: the route is in the URL, so a reload or the tray lands where it should.

export type RouteName =
	| 'today'
	| 'goals'
	| 'goals.new'
	| 'goal.plan'
	| 'goal.calendar'
	| 'goal.stats'
	| 'goal.revise'
	| 'goal.retro'
	| 'goal.trials'
	| 'trial'
	| 'settings';

export type Route = { name: RouteName; params: Record<string, string> };

const GOAL_TABS = ['plan', 'calendar', 'stats', 'trials', 'revise', 'retro'] as const;
const TODAY: Route = { name: 'today', params: {} };

export function parse(hash: string): Route {
	const [path = '', search = ''] = hash.replace(/^#\/?/, '').split('?');
	const query = Object.fromEntries(new URLSearchParams(search));
	const route = match(path.split('/').filter(Boolean));
	return { name: route.name, params: { ...query, ...route.params } };
}

function match(parts: string[]): Route {
	const [first, second, third, fourth] = parts;
	if (parts.length === 1 && first === 'today') return TODAY;
	if (parts.length === 1 && first === 'goals') return { name: 'goals', params: {} };
	if (parts.length === 1 && first === 'settings') return { name: 'settings', params: {} };
	if (parts.length === 2 && first === 'goals' && second === 'new')
		return { name: 'goals.new', params: {} };
	if (parts.length === 3 && first === 'goals' && second) {
		const tab = GOAL_TABS.find((t) => t === third);
		if (tab) return { name: `goal.${tab}`, params: { id: second } };
	}
	if (parts.length === 4 && first === 'goals' && second && third === 'trials' && fourth)
		return { name: 'trial', params: { id: second, mid: fourth } };
	return TODAY;
}

let current = $state<Route>(parse(typeof location === 'undefined' ? '' : location.hash));

if (typeof window !== 'undefined') {
	window.addEventListener('hashchange', () => (current = parse(location.hash)));
}

export const router = {
	get route(): Route {
		return current;
	},
};

export function go(path: string): void {
	location.hash = path.startsWith('#') ? path : `#${path}`;
}
