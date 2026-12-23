import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_PORT,
  MAX_PORT,
  isValidPort,
  parseAdditionalPorts,
  getSitePorts,
  getUsedPortsMap,
  findNextAvailablePort,
  findPortConflicts,
} from '../public/ports.js';

test('isValidPort validates integer range 1..65535', () => {
  assert.equal(isValidPort(1), true);
  assert.equal(isValidPort(3000), true);
  assert.equal(isValidPort('8080'), true);
  assert.equal(isValidPort(65535), true);

  assert.equal(isValidPort(0), false);
  assert.equal(isValidPort(-1), false);
  assert.equal(isValidPort(65536), false);
  assert.equal(isValidPort(3000.5), false);
  assert.equal(isValidPort('3000a'), false);
  assert.equal(isValidPort(''), false);
  assert.equal(isValidPort(null), false);
});

test('parseAdditionalPorts handles commas, spaces, duplicates, and invalid tokens', () => {
  assert.deepEqual(parseAdditionalPorts(''), { ports: [], invalid: [] });
  assert.deepEqual(parseAdditionalPorts('5432, 6379 5432, 9000'), {
    ports: [5432, 6379, 9000],
    invalid: [],
  });
  assert.deepEqual(parseAdditionalPorts('3000, abc, 70000, 0, 8080'), {
    ports: [3000, 8080],
    invalid: ['abc', '70000', '0'],
  });
});

test('getUsedPortsMap collects primary and extraPorts and respects excludeId', () => {
  const sites = [
    { id: 'a', name: 'App A', port: 3000, extraPorts: [5432, 6379] },
    { id: 'b', name: 'App B', port: 3001, extraPorts: [] },
  ];

  const allMap = getUsedPortsMap(sites);
  assert.deepEqual([...allMap.keys()].sort((x, y) => x - y), [3000, 3001, 5432, 6379]);
  assert.equal(allMap.get(3000)[0].id, 'a');

  const excludedMap = getUsedPortsMap(sites, 'a');
  assert.deepEqual([...excludedMap.keys()], [3001]);
});

test('findNextAvailablePort skips contiguous blocks, gaps, and extraPorts', () => {
  assert.equal(findNextAvailablePort([], 3000), 3000);

  const sites = [
    { id: '1', name: 'Web', port: 3000, extraPorts: [3002] },
    { id: '2', name: 'API', port: 3001, extraPorts: [8000] },
  ];

  assert.equal(findNextAvailablePort(sites, 3000), 3003);
  assert.equal(findNextAvailablePort(sites, 8000), 8001);

  const withGap = [
    { id: '1', name: 'Web', port: 3000 },
    { id: '2', name: 'API', port: 3002 },
  ];
  assert.equal(findNextAvailablePort(withGap, 3000), 3001);
});

test('findNextAvailablePort handles 65535 boundary', () => {
  const fullTop = [{ id: 'max', name: 'Max', port: MAX_PORT }];
  assert.equal(findNextAvailablePort(fullTop, MAX_PORT), null);
  assert.equal(findNextAvailablePort([], MIN_PORT), 1);
});

test('findPortConflicts detects conflicts and ignores excludeId', () => {
  const sites = [
    { id: '1', name: 'Blog', port: 3000, extraPorts: [5432] },
    { id: '2', name: 'Docs', port: 4000 },
  ];

  const conflicts = findPortConflicts(sites, [3000, 4000, 5000]);
  assert.equal(conflicts.length, 2);
  assert.equal(conflicts[0].port, 3000);
  assert.equal(conflicts[1].port, 4000);

  const selfEdit = findPortConflicts(sites, [3000, 5432], '1');
  assert.equal(selfEdit.length, 0);
});

test('getSitePorts returns sorted unique ports', () => {
  assert.deepEqual(getSitePorts({ port: 8080, extraPorts: [3000, 8080, 5432] }), [3000, 5432, 8080]);
});
