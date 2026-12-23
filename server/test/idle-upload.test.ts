import assert from 'node:assert/strict';
import fs from 'node:fs';
import net, { type AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createHarness, createRepo, signup, auth, type Harness, type Session } from './helpers.ts';

/**
 * 폰이 와이파이에서 LTE 로 넘어가면 옛 TCP 연결은 끊겼다는 신호 없이 열린 채로 남는다. inject 로는 흉내 낼 수 없어
 * 진짜 소켓으로 헤더와 앞부분만 보내고 가만히 둔다.
 */
describe('보내다 멈춘 연결', () => {
  let h: Harness;
  let user: Session;
  let repoId: string;
  let port: number;
  const sockets: net.Socket[] = [];

  before(async () => {
    h = await createHarness();
    // 이 시험은 이 값에 기댄다 — 옛 코드에는 없어 그대로 멈춘다.
    h.ctx.blobs.receiveIdleMs = 150;
    user = await signup(h.app, '사용자');
    repoId = await createRepo(h.app, user, '저장소');
    await h.app.listen({ host: '127.0.0.1', port: 0 });
    port = (h.app.server.address() as AddressInfo).port;
  });
  after(async () => {
    for (const socket of sockets) socket.destroy();
    await h.close();
  });

  /** 본문을 다 보내겠다고 하고 앞부분만 보낸다. 받은 응답을 모아 둔다. */
  const sendHalf = (head: string[], bodyStart: Buffer) => {
    const socket = net.connect(port, '127.0.0.1');
    sockets.push(socket);
    const seen = { data: '', closed: false };
    socket.on('data', (chunk) => (seen.data += chunk.toString()));
    socket.on('close', () => (seen.closed = true));
    socket.on('error', () => {});
    socket.write([...head, 'Host: x', `Authorization: Bearer ${user.token}`, '', ''].join('\r\n'));
    socket.write(bodyStart);
    return seen;
  };
  const until = async (check: () => boolean, what: string) => {
    const deadline = Date.now() + 3000;
    while (!check()) {
      assert.ok(Date.now() < deadline, `기다리다 끝남: ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  const newSession = async (size: number) =>
    (
      await h.app.inject({
        method: 'POST',
        url: `/api/repos/${repoId}/uploads`,
        headers: auth(user),
        payload: { name: 'a.bin', size },
      })
    ).json().upload.id as string;
  const put = (id: string, offset: number, chunk: Buffer) =>
    h.app.inject({
      method: 'PUT',
      url: `/api/uploads/${id}?offset=${offset}`,
      headers: { ...auth(user), 'content-type': 'application/octet-stream' },
      payload: chunk,
    });

  it('조각이 오다 멈추면 그 요청만 버리고 세션을 놓아, 같은 자리에서 다시 보낼 수 있다', async () => {
    const data = Buffer.alloc(1000, 7);
    const id = await newSession(data.length);
    const file = path.join(h.ctx.config.blobDir, 'tmp', `session_${id}`);
    sendHalf(
      [`PUT /api/uploads/${id}?offset=0 HTTP/1.1`, 'Content-Type: application/octet-stream', 'Content-Length: 1000'],
      data.subarray(0, 400),
    );
    await until(() => fs.statSync(file).size === 400, '앞부분이 쓰임');
    assert.equal((await put(id, 0, data)).statusCode, 409, '아직은 받는 중');

    let last = 409;
    const deadline = Date.now() + 3000;
    while (last === 409 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      last = (await put(id, 0, data)).statusCode;
    }
    assert.equal(last, 200, '멈춘 연결을 놓은 뒤에는 받아야 한다');
    assert.equal(fs.readFileSync(file).equals(data), true, '반쯤 온 조각이 섞이지 않는다');
  });

  it('느려도 조금씩 오면 끊지 않는다', async () => {
    const id = await newSession(5);
    const seen = sendHalf(
      [`PUT /api/uploads/${id}?offset=0 HTTP/1.1`, 'Content-Type: application/octet-stream', 'Content-Length: 5'],
      Buffer.from('1'),
    );
    const socket = sockets.at(-1)!;
    for (const byte of '2345') {
      await new Promise((resolve) => setTimeout(resolve, 80));
      socket.write(byte);
    }
    await until(() => seen.data.includes('HTTP/1.1 '), '응답');
    assert.match(seen.data, /HTTP\/1\.1 200/);
  });

  it('직접 올리기(multipart)도 멈추면 임시 파일을 지우고 끝낸다', async () => {
    const tmp = path.join(h.ctx.config.blobDir, 'tmp');
    const uploading = () => fs.readdirSync(tmp).filter((name) => name.startsWith('up_')).length;
    const seen = sendHalf(
      [
        `POST /api/repos/${repoId}/files?path=a.txt HTTP/1.1`,
        'Content-Type: multipart/form-data; boundary=b',
        'Content-Length: 5000',
      ],
      Buffer.from('--b\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\n\r\n앞부분만'),
    );
    await until(() => uploading() === 1, '받기 시작');
    await until(() => uploading() === 0, '임시 파일 정리');
    await until(() => seen.data !== '' || seen.closed, '응답');
    assert.match(seen.data, /HTTP\/1\.1 400/);
    assert.match(seen.data, /connection: close/i, '본문이 남은 연결을 다시 쓰지 않는다');
  });
});
