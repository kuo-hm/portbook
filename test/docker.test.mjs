import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseDockerPorts,
  parseDockerPsOutput,
  parseDockerApiContainers,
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

test('parseDockerApiContainers parses Docker Engine /containers/json output', () => {
  const apiItems = [
    {
      Id: '37418e567122abcdef',
      Names: ['/keycloak'],
      Image: 'sha256:ef45306838e54b9c',
      State: 'running',
      Status: 'Up 51 minutes',
      Labels: { 'com.docker.compose.project': 'keycloak' },
      Ports: [
        { IP: '0.0.0.0', PrivatePort: 8080, PublicPort: 8080, Type: 'tcp' },
        { IP: '::', PrivatePort: 8080, PublicPort: 8080, Type: 'tcp' },
        { IP: '0.0.0.0', PrivatePort: 8081, PublicPort: 8081, Type: 'tcp' },
        { IP: '', PrivatePort: 8443, Type: 'tcp' },
      ],
    },
    {
      Id: 'internal123456',
      Names: ['/internal'],
      Image: 'worker:latest',
      State: 'running',
      Status: 'Up 5 minutes',
      Labels: {},
      Ports: [{ IP: '', PrivatePort: 9000, Type: 'tcp' }],
    },
  ];

  const containers = parseDockerApiContainers(apiItems);
  assert.equal(containers.length, 1);
  assert.equal(containers[0].id, 'docker:37418e567122');
  assert.equal(containers[0].name, 'keycloak');
  assert.equal(containers[0].port, 8080);
  assert.deepEqual(containers[0].extraPorts, [8081]);
  assert.equal(containers[0].host, 'docker (keycloak)');
  assert.equal(containers[0].image, 'ef45306838e5');
});

test('getDockerContainers prefers socket, falls back to CLI, and handles both failing', async () => {
  let cliCalled = false;
  const fromSocket = await getDockerContainers({
    querySocketFn: async () => [{ id: 'docker:1', name: 'sock-app', port: 3000, extraPorts: [] }],
    execFileFn: async () => {
      cliCalled = true;
      return { stdout: '' };
    },
  });
  assert.equal(fromSocket.available, true);
  assert.equal(fromSocket.containers[0].name, 'sock-app');
  assert.equal(cliCalled, false);

  const fromCli = await getDockerContainers({
    querySocketFn: async () => {
      throw new Error('ENOENT');
    },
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
  assert.equal(fromCli.available, true);
  assert.equal(fromCli.containers[0].port, 5433);

  const missing = await getDockerContainers({
    querySocketFn: async () => {
      throw new Error('EACCES');
    },
    execFileFn: async () => {
      const err = new Error('spawn docker ENOENT');
      err.code = 'ENOENT';
      throw err;
    },
  });
  assert.equal(missing.available, false);
  assert.deepEqual(missing.containers, []);
  assert.match(missing.error, /Docker socket/);
});
