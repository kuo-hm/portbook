import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseDockerPorts,
  parseDockerPsOutput,
  getDockerContainers,
} from '../docker.mjs';

test('parseDockerPorts ignores exposed-only ports and deduplicates IPv4/IPv6', () => {
  const raw = '8443/tcp, 0.0.0.0:8080-8081->8080-8081/tcp, [::]:8080-8081->8080-8081/tcp, 9000/tcp';
  const result = parseDockerPorts(raw);
  assert.deepEqual(result.hostPorts, [8080, 8081]);
  assert.deepEqual(result.mappings, [
    { hostPort: 8080, containerPort: '8080', protocol: 'tcp', hostIp: '0.0.0.0' },
    { hostPort: 8081, containerPort: '8081', protocol: 'tcp', hostIp: '0.0.0.0' },
  ]);
});

test('parseDockerPorts handles specific bind IP and UDP', () => {
  const raw = '127.0.0.1:5433->5432/tcp, 0.0.0.0:5353->53/udp';
  const result = parseDockerPorts(raw);
  assert.deepEqual(result.hostPorts, [5353, 5433]);
  assert.equal(result.mappings.length, 2);
  assert.equal(result.mappings[0].hostIp, '127.0.0.1');
  assert.equal(result.mappings[1].protocol, 'udp');
});

test('parseDockerPsOutput parses containers with host ports and skips unexposed ones', () => {
  const stdout = [
    JSON.stringify({
      ID: '37418e567122',
      Names: 'keycloak',
      Image: 'keycloak:26',
      State: 'running',
      Status: 'Up 40 minutes',
      Ports: '8443/tcp, 0.0.0.0:8080-8081->8080-8081/tcp, [::]:8080-8081->8080-8081/tcp',
      Labels: 'com.docker.compose.project=keycloak,other=val',
    }),
    JSON.stringify({
      ID: 'abc123',
      Names: 'internal-worker',
      Image: 'worker:latest',
      State: 'running',
      Status: 'Up 10 minutes',
      Ports: '9000/tcp',
      Labels: '',
    }),
  ].join('\n');

  const containers = parseDockerPsOutput(stdout);
  assert.equal(containers.length, 1);
  assert.equal(containers[0].id, 'docker:37418e567122');
  assert.equal(containers[0].source, 'docker');
  assert.equal(containers[0].name, 'keycloak');
  assert.equal(containers[0].port, 8080);
  assert.deepEqual(containers[0].extraPorts, [8081]);
  assert.equal(containers[0].host, 'docker (keycloak)');
  assert.equal(containers[0].url, 'http://localhost:8080');
});

test('getDockerContainers returns available:true on success and handles ENOENT', async () => {
  const ok = await getDockerContainers({
    execFileFn: async () => ({
      stdout: JSON.stringify({
        ID: 'f557071edcfc',
        Names: 'keycloak-db',
        Image: 'postgres:16-alpine',
        State: 'running',
        Status: 'Up 40 minutes',
        Ports: '0.0.0.0:5433->5432/tcp',
        Labels: '',
      }),
    }),
  });
  assert.equal(ok.available, true);
  assert.equal(ok.containers.length, 1);
  assert.equal(ok.containers[0].port, 5433);

  const missing = await getDockerContainers({
    execFileFn: async () => {
      const err = new Error('spawn docker ENOENT');
      err.code = 'ENOENT';
      throw err;
    },
  });
  assert.equal(missing.available, false);
  assert.deepEqual(missing.containers, []);
  assert.equal(missing.error, 'Docker CLI not found');
});
