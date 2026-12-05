// Every device comes back at once: each pulls what it missed, pushes a setting it made offline, and
// asks for today; refused, it waits as told and tries again. TOKENS are bearer tokens, one per user.
//   docker run --rm -i --network host -e URL=http://localhost:4600 -e TOKENS=a,b,c \
//     -e DEVICES=200 grafana/k6 run - < deploy/load/reconnect-burst.js
import http from 'k6/http';
import { check, sleep } from 'k6';
import { uuidv4 } from 'https://jslib.k6.io/k6-utils/1.4.0/index.js';

const { URL, TOKENS, DEVICES = '200', DURATION = '20s' } = __ENV;
const tokens = TOKENS.split(',');

export const options = {
	scenarios: { burst: { executor: 'constant-vus', vus: Number(DEVICES), duration: DURATION } },
	thresholds: {
		// Served, or refused in an orderly way: never an error or a timeout.
		checks: ['rate>0.999'],
		'http_req_duration{expected_response:true}': ['p(95)<1000'],
	},
};

const deviceId = uuidv4();
let since = '0';

/** Sends until it is not refused. */
function send(method, path, body) {
	const params = {
		headers: {
			authorization: `Bearer ${tokens[__VU % tokens.length]}`,
			'content-type': 'application/json',
		},
		tags: { name: path.split('?')[0] },
	};
	for (;;) {
		const answer = http.request(method, `${URL}${path}`, body && JSON.stringify(body), params);
		check(answer, { 'served or refused': (r) => r.status === 200 || r.status === 503 });
		if (answer.status !== 503) return answer;
		sleep(Number(answer.headers['Retry-After'] || 1) + Math.random());
	}
}

export default function () {
	if (since === '0') send('POST', '/devices', { id: deviceId, platform: 'other', name: 'k6' });
	const pull = send('GET', `/sync/pull?since=${since}`);
	if (pull.status === 200) since = pull.json('nextSince');
	const fact = {
		id: uuidv4(),
		goalId: null,
		type: 'settings.changed',
		v: 1,
		occurredAt: new Date().toISOString(),
		data: {},
	};
	send('POST', '/facts', { deviceId, facts: [fact] });
	send('GET', '/today');
	sleep(1);
}
