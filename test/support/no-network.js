// Imported first by every test file. Any attempt to use the network throws,
// so no test can ever reach api.torn.com (or anything else).
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import dns from 'node:dns';
import { syncBuiltinESMExports } from 'node:module';

export class NetworkBlockedError extends Error {}

const block = (what) =>
  function blocked() {
    throw new NetworkBlockedError('Network access is blocked in tests (' + what + ')');
  };

globalThis.fetch = block('fetch');
globalThis.XMLHttpRequest = function XMLHttpRequest() {
  throw new NetworkBlockedError('Network access is blocked in tests (XMLHttpRequest)');
};
http.request = block('http.request');
http.get = block('http.get');
https.request = block('https.request');
https.get = block('https.get');
net.connect = block('net.connect');
net.createConnection = block('net.createConnection');
tls.connect = block('tls.connect');
dns.lookup = block('dns.lookup');
syncBuiltinESMExports();
