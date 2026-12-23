import Ionicons from '@expo/vector-icons/Ionicons';
import * as Clipboard from 'expo-clipboard';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Linking, Pressable, Switch, View } from 'react-native';
import { formatDateTime, type HostStatus, type HostTools, type HostTunnelMode } from '@listup/shared';
import { HOST_STATE_BADGE, useEnterOwnServer } from '../src/components/HostCard';
import {
  Badge,
  Body,
  Button,
  Caption,
  Card,
  EmptyState,
  ErrorNotice,
  Field,
  IconButton,
  Input,
  Loading,
  Row,
  Screen,
  Subtitle,
  Title,
} from '../src/components/ui';
import { notifySuccess } from '../src/lib/dialogs';
import { desktopBridge, desktopErrorMessage, isOwnHostUrl, useHostStatus } from '../src/lib/desktop';
import { useAuth } from '../src/state/auth';
import { serverUrl } from '../src/state/servers';
import { fontSize, monoFont, radius, spacing, useTheme } from '../src/theme';

/** PC 앱 — 이 PC 에서 연 서버를 켜고 끄고, 공개 방식·계정·데이터를 다룬다. */
export default function HostScreen() {
  const host = desktopBridge()?.host;
  const status = useHostStatus();

  if (!host) {
    return (
      <Screen>
        <EmptyState
          icon="desktop-outline"
          title="PC 앱에서만 열 수 있습니다"
          description="이 PC 를 서버로 쓰려면 ListUp PC 앱을 설치하세요. 명령줄로 여는 방법은 README 에 있습니다."
        />
      </Screen>
    );
  }
  if (!status) return <Loading />;
  return <HostPanel status={status} />;
}

function HostPanel({ status }: { status: HostStatus }) {
  const host = desktopBridge()!.host;
  const enterOwnServer = useEnterOwnServer();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const running = status.state === 'running';
  const stopped = status.state === 'stopped' || status.state === 'error';
  const badge = HOST_STATE_BADGE[status.state];

  /** 버튼 하나의 일을 한다 — 도는 동안 그 버튼만 돌고, 실패하면 위에 이유를 보인다. */
  const act = async (name: string, work: () => Promise<unknown>) => {
    setBusy(name);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(desktopErrorMessage(err, '하지 못했습니다.'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Screen>
      <View style={{ gap: spacing.sm }}>
        <Title>이 PC 서버</Title>
        <Subtitle>
          이 PC 를 ListUp 서버로 씁니다. 켜 두는 동안 초대한 사람들이 들어올 수 있고, 창을 닫아도 트레이에서
          계속 돕니다. 계정과 파일은 이 PC 의 데이터 폴더에 쌓입니다.
        </Subtitle>
      </View>

      <FirstSteps
        status={status}
        entering={busy === 'signup'}
        onEnter={() => void act('signup', () => enterOwnServer(status, { signup: true }))}
      />

      {status.settingsNotice ? <ErrorNotice message={status.settingsNotice} /> : null}
      {error ? <ErrorNotice message={error} /> : null}

      <Card style={{ gap: spacing.md }}>
        <Row gap={spacing.sm}>
          <Body style={{ fontWeight: '600' }}>서버</Body>
          <Badge label={badge.label} tone={badge.tone} />
        </Row>
        {status.error ? <ErrorNotice message={status.error} /> : null}
        <Row gap={spacing.sm} wrap>
          {running || status.state === 'stopping' ? (
            <>
              <Button
                label="들어가기"
                icon="log-in-outline"
                disabled={!running}
                loading={busy === 'enter'}
                onPress={() => void act('enter', () => enterOwnServer(status))}
              />
              <Button
                label="서버 끄기"
                variant="danger"
                icon="power"
                loading={busy === 'stop' || status.state === 'stopping'}
                onPress={() => void act('stop', () => host.stop())}
              />
            </>
          ) : (
            <Button
              label="서버 켜기"
              icon="power"
              loading={busy === 'start' || status.state === 'starting'}
              onPress={() => void act('start', () => host.start())}
            />
          )}
        </Row>
      </Card>

      <AddressCard status={status} />
      <TunnelCard status={status} act={act} busy={busy} />
      <ResetCodeCard running={running} />
      <StartupCard status={status} stopped={stopped} act={act} busy={busy} />
      <DataCard status={status} stopped={stopped} act={act} busy={busy} />
      <LogCard running={running} />
    </Screen>
  );
}

type Act = (name: string, work: () => Promise<unknown>) => Promise<void>;

function CopyLine({ label, value }: { label: string; value: string }) {
  const { colors } = useTheme();
  return (
    <Row style={{ justifyContent: 'space-between' }}>
      <View style={{ flexShrink: 1, gap: 2 }}>
        <Caption>{label}</Caption>
        <Body numberOfLines={1} style={{ fontFamily: monoFont, color: colors.text }}>
          {value}
        </Body>
      </View>
      <IconButton
        icon="copy-outline"
        label={`${label} 복사`}
        onPress={() => {
          void Clipboard.setStringAsync(value).then(() => notifySuccess('주소를 복사했습니다.'));
        }}
      />
    </Row>
  );
}

/**
 * 처음 서버를 여는 사람을 위한 차례 — 켜기, 밖에서 들어오게, 이름, 내 계정. 이 PC 서버에 로그인한 적이
 * 생기면(계정이 있으면) 사라진다. 저마다 상태에서 저절로 체크되므로 따로 저장하는 것은 없다.
 */
function FirstSteps({ status, entering, onEnter }: { status: HostStatus; entering: boolean; onEnter: () => void }) {
  const { colors } = useTheme();
  const { servers } = useAuth();
  const running = status.state === 'running';
  const hasAccount = servers.some((entry) => isOwnHostUrl(serverUrl(entry), status) && entry.user !== null);
  if (hasAccount) return null;

  const steps: { done: boolean; title: string; detail: string; optional?: boolean }[] = [
    { done: running, title: '서버 켜기', detail: '아래 "서버 켜기"를 누릅니다. 이 PC 가 켜져 있는 동안 들어올 수 있습니다.' },
    {
      done: status.tunnel.state === 'on' && !!status.tunnel.url,
      title: '밖에서 들어오게 하기',
      detail: '다른 집·데이터로 들어올 사람이 있으면 "공개 방식"에서 고릅니다. 같은 공유기에서만 쓸 거면 건너뜁니다.',
      optional: true,
    },
    {
      done: status.serverName !== null,
      title: '서버 이름 정하기',
      detail: '들어오는 사람의 서버 목록에 이 이름으로 보입니다(예: 우리집 사진 서버).',
      optional: true,
    },
    { done: false, title: '내 계정 만들기', detail: '들어가서 "회원가입"으로 이 서버의 첫 계정을 만듭니다. 그다음 저장소를 만들고 초대 화면의 링크·QR 로 사람을 부릅니다.' },
  ];

  return (
    <Card style={{ gap: spacing.md }}>
      <Body style={{ fontWeight: '600' }}>처음 시작하기</Body>
      {steps.map((step) => (
        <Row key={step.title} gap={spacing.sm} style={{ alignItems: 'flex-start' }}>
          <Ionicons
            name={step.done ? 'checkmark-circle' : 'ellipse-outline'}
            size={18}
            color={step.done ? colors.success : colors.textFaint}
          />
          <View style={{ flex: 1, gap: 2 }}>
            <Body style={{ fontWeight: '600' }}>
              {step.title}
              {step.optional ? <Caption> · 선택</Caption> : null}
            </Body>
            <Caption>{step.detail}</Caption>
          </View>
        </Row>
      ))}
      <Button
        label="들어가서 내 계정 만들기"
        icon="person-add-outline"
        onPress={onEnter}
        loading={entering}
        disabled={!running}
      />
    </Card>
  );
}

function AddressCard({ status }: { status: HostStatus }) {
  if (status.state !== 'running') return null;
  const publicUrl = status.tunnel.state === 'on' ? status.tunnel.url : null;
  return (
    <Card style={{ gap: spacing.md }}>
      <Body style={{ fontWeight: '600' }}>들어오는 주소</Body>
      {publicUrl ? <CopyLine label="밖에서 (공개 주소)" value={publicUrl} /> : null}
      {status.lanUrls.map((url, index) => (
        <CopyLine key={url} label={index === 0 ? '같은 공유기에서' : '같은 공유기에서 (다른 네트워크 어댑터)'} value={url} />
      ))}
      <CopyLine label="이 PC 에서" value={status.localUrl} />
      <Caption>
        초대 링크는 이 서버에 들어가 저장소의 초대 화면에서 만듭니다. 공개 주소가 켜져 있으면 링크에 그 주소가
        들어갑니다.
      </Caption>
    </Card>
  );
}

const TUNNEL_OPTIONS: { mode: HostTunnelMode; title: string; description: string }[] = [
  { mode: 'off', title: '공개하지 않음', description: '이 PC 와 같은 공유기에서만 들어옵니다.' },
  {
    mode: 'tailscale',
    title: 'Tailscale Funnel',
    description: '고정 주소(*.ts.net). Tailscale 계정만 있으면 무료입니다. 처음 한 번 Funnel 을 허용해야 합니다.',
  },
  {
    mode: 'quick',
    title: 'Cloudflare 빠른 터널',
    description: '계정 없이 바로 됩니다. 대신 서버를 켤 때마다 주소가 바뀌어 초대 링크를 다시 보내야 합니다.',
  },
];

function toolNote(mode: HostTunnelMode, tools: HostTools | null): string | null {
  if (!tools) return null;
  if (mode === 'tailscale') {
    if (!tools.tailscale.installed) return 'Tailscale 이 설치돼 있지 않습니다 (tailscale.com/download).';
    if (!tools.tailscale.hostname) return 'Tailscale 에 로그인돼 있지 않습니다.';
    return `https://${tools.tailscale.hostname}`;
  }
  if (mode === 'quick' && !tools.cloudflared.installed) {
    return 'cloudflared 가 설치돼 있지 않습니다 (winget install Cloudflare.cloudflared).';
  }
  return null;
}

function TunnelCard({ status, act, busy }: { status: HostStatus; act: Act; busy: string | null }) {
  const host = desktopBridge()!.host;
  const { colors } = useTheme();
  const [tools, setTools] = useState<HostTools | null>(null);

  // 설치·로그인은 앱 밖에서 하므로 화면에 돌아올 때마다 다시 본다.
  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      void host.inspectTools().then((found) => {
        if (!cancelled) setTools(found);
      });
      return () => {
        cancelled = true;
      };
    }, [host]),
  );

  const tunnel = status.tunnel;
  return (
    <Card style={{ gap: spacing.md }}>
      <Body style={{ fontWeight: '600' }}>밖에서 들어오기</Body>
      <View role="radiogroup" aria-label="밖에서 들어오기" style={{ gap: spacing.md }}>
        {TUNNEL_OPTIONS.map((option) => {
          const chosen = tunnel.mode === option.mode;
          const note = toolNote(option.mode, tools);
          return (
            <Pressable
              key={option.mode}
              onPress={() => void act(`tunnel-${option.mode}`, () => host.update({ tunnel: option.mode }))}
              disabled={busy !== null}
              accessibilityRole="radio"
              aria-checked={chosen}
              accessibilityLabel={option.title}
              style={({ pressed }) => ({
                flexDirection: 'row',
                gap: spacing.md,
                alignItems: 'flex-start',
                opacity: busy !== null ? 0.5 : pressed ? 0.6 : 1,
              })}
            >
              <View
                style={{
                  width: 18,
                  height: 18,
                  marginTop: 2,
                  borderRadius: 9,
                  borderWidth: 2,
                  borderColor: chosen ? colors.accent : colors.inputBorder,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {chosen ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent }} /> : null}
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <Body>{option.title}</Body>
                <Caption>{option.description}</Caption>
                {note ? <Caption style={{ fontFamily: monoFont }}>{note}</Caption> : null}
              </View>
            </Pressable>
          );
        })}
      </View>

      {tunnel.state === 'starting' ? <Caption>공개 주소를 여는 중…</Caption> : null}
      {tunnel.message ? (
        tunnel.state === 'error' ? (
          <ErrorNotice message={tunnel.message} />
        ) : (
          <Caption style={{ color: colors.textMuted }}>{tunnel.message}</Caption>
        )
      ) : null}
      {tunnel.actionUrl ? (
        <Button
          label="Tailscale 에서 허용하기"
          icon="open-outline"
          variant="secondary"
          onPress={() => void Linking.openURL(tunnel.actionUrl!)}
        />
      ) : null}
      {status.state !== 'running' ? <Caption>고른 방식은 서버를 켜면 열립니다.</Caption> : null}
      <Caption style={{ fontSize: fontSize.xs }}>
        이름 있는 Cloudflare 터널(자기 도메인)은 명령줄 서버(npm run serve)에서 씁니다.
      </Caption>
    </Card>
  );
}

function ResetCodeCard({ running }: { running: boolean }) {
  const host = desktopBridge()!.host;
  const [email, setEmail] = useState('');
  const [issued, setIssued] = useState<{ email: string; code: string; expiresAt: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const issue = async () => {
    if (busy || !running || !email.trim()) return;
    setBusy(true);
    setError(null);
    setIssued(null);
    try {
      const result = await host.issueResetCode(email.trim());
      if (!result) setError(`이 서버에 ${email.trim()} 계정이 없습니다.`);
      else setIssued({ email: email.trim(), ...result });
    } catch (err) {
      setError(desktopErrorMessage(err, '발급하지 못했습니다.'));
    } finally {
      setBusy(false);
    }
  };

  const until = issued ? formatDateTime(issued.expiresAt) : '';

  // 아이디를 모르는 사람 — 이름·아이디 일부로 찾아 고르면 위 칸에 채운다(1.10 까지의 PC 앱 본체에는 findUsers 가 없다).
  const canFind = typeof host.findUsers === 'function';
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ loginId: string; displayName: string; createdAt: number }[] | null>(null);
  const [finding, setFinding] = useState(false);
  const find = async () => {
    if (finding || !running || !query.trim() || !host.findUsers) return;
    setFinding(true);
    setError(null);
    try {
      setFound(await host.findUsers(query.trim()));
    } catch (err) {
      setError(desktopErrorMessage(err, '찾지 못했습니다.'));
    } finally {
      setFinding(false);
    }
  };

  return (
    <Card style={{ gap: spacing.md }}>
      <Body style={{ fontWeight: '600' }}>비밀번호를 잊은 사람</Body>
      <Caption>
        재설정 코드를 발급해 본인에게 전해 주세요. 앱 로그인 화면의 "비밀번호를 잊었나요?" 에서 새 비밀번호를
        정합니다. 코드는 30분 동안 한 번 쓸 수 있고, 새 비밀번호를 정하면 그 계정의 다른 기기 로그인은 끊깁니다.
      </Caption>
      {error ? <ErrorNotice message={error} /> : null}
      <Field label="아이디" hint="그 사람이 로그인할 때 쓰는 아이디(예전에 이메일로 가입했다면 그 이메일)">
        <Input
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="그 사람의 아이디"
          onSubmitEditing={() => void issue()}
        />
      </Field>
      <Button
        label="재설정 코드 발급"
        icon="key-outline"
        variant="secondary"
        loading={busy}
        disabled={!running || !email.trim()}
        onPress={() => void issue()}
      />
      {!running ? <Caption>서버가 켜져 있을 때 발급할 수 있습니다.</Caption> : null}
      {issued ? (
        <CopyLine label={`${issued.email} · ${until}까지`} value={issued.code} />
      ) : null}

      {canFind ? (
        <>
          <Field label="아이디를 모르면 이름으로 찾기" hint="이름이나 아이디의 일부. 본인인지 확인한 뒤 알려 주세요.">
            <Input
              value={query}
              onChangeText={setQuery}
              autoCorrect={false}
              placeholder="예: 홍길"
              accessibilityLabel="계정 찾기"
              onSubmitEditing={() => void find()}
            />
          </Field>
          <Button
            label="계정 찾기"
            icon="search-outline"
            variant="ghost"
            loading={finding}
            disabled={!running || !query.trim()}
            onPress={() => void find()}
          />
          {found && found.length === 0 ? <Caption>그런 이름·아이디의 계정이 없습니다.</Caption> : null}
          {found && found.length > 0
            ? found.slice(0, 20).map((user) => (
                <Button
                  key={user.loginId}
                  label={`${user.loginId} · ${user.displayName}`}
                  accessibilityLabel={`${user.loginId} 아이디를 위 칸에 넣기`}
                  variant="secondary"
                  compact
                  onPress={() => setEmail(user.loginId)}
                />
              ))
            : null}
          {found && found.length > 20 ? <Caption>더 있습니다. 더 길게 적어 좁혀 주세요.</Caption> : null}
        </>
      ) : null}
    </Card>
  );
}

function SwitchRow({
  label,
  description,
  value,
  onChange,
}: {
  label: string;
  description: string;
  value: boolean;
  onChange: (next: boolean) => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={() => onChange(!value)}
      accessibilityRole="switch"
      aria-checked={value}
      accessibilityLabel={label}
      style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <Body>{label}</Body>
        <Caption>{description}</Caption>
      </View>
      <Switch value={value} onValueChange={onChange} trackColor={{ true: colors.accent, false: colors.inputBorder }} aria-hidden />
    </Pressable>
  );
}

function StartupCard({ status, stopped, act, busy }: { status: HostStatus; stopped: boolean; act: Act; busy: string | null }) {
  const host = desktopBridge()!.host;
  const [port, setPort] = useState(String(status.port));
  useEffect(() => setPort(String(status.port)), [status.port]);
  const portNumber = Number(port);
  const portValid = /^\d+$/.test(port) && portNumber >= 1 && portNumber <= 65535;
  const [name, setName] = useState(status.serverName ?? '');
  useEffect(() => setName(status.serverName ?? ''), [status.serverName]);
  const nameChanged = name.trim() !== (status.serverName ?? '');

  return (
    <Card style={{ gap: spacing.lg }}>
      <Body style={{ fontWeight: '600' }}>실행</Body>
      <Field
        label="서버 이름"
        hint={`초대받은 사람이 서버를 더할 때 이 이름이 목록에 들어갑니다.${stopped ? '' : ' 서버를 다시 켜면 적용됩니다.'}`}
      >
        <Row gap={spacing.sm}>
          <Input
            value={name}
            onChangeText={setName}
            placeholder="예: 우리집 음악서버"
            maxLength={60}
            style={{ flex: 1 }}
          />
          <Button
            label="이름 저장"
            variant="secondary"
            compact
            disabled={!nameChanged}
            loading={busy === 'server-name'}
            onPress={() => void act('server-name', () => host.update({ serverName: name.trim() || null }))}
          />
        </Row>
      </Field>
      {status.signup ? (
        <SwitchRow
          label="초대받은 사람만 가입"
          description={`켜면 초대 링크나 코드가 있어야 새 계정을 만들 수 있습니다. 이미 있는 계정은 그대로입니다.${stopped ? '' : ' 서버를 다시 켜면 적용됩니다.'}`}
          value={status.signup === 'invite'}
          onChange={(next) => void act('signup-policy', () => host.update({ signup: next ? 'invite' : 'open' }))}
        />
      ) : null}
      <SwitchRow
        label="앱을 열 때 서버도 켜기"
        description="ListUp 을 켜면 서버가 함께 켜집니다."
        value={status.autoStart}
        onChange={(next) => void act('auto-start', () => host.update({ autoStart: next }))}
      />
      <SwitchRow
        label="Windows 에 로그인하면 켜기"
        description="창 없이 트레이에서 켜지고 서버도 켭니다. PC 를 다시 켜도 서버가 이어집니다."
        value={status.openAtLogin}
        onChange={(next) => void act('open-at-login', () => host.update({ openAtLogin: next }))}
      />
      <Field label="포트" hint={stopped ? '다른 프로그램이 4000 을 쓰고 있으면 바꾸세요.' : '서버를 끈 뒤에 바꿀 수 있습니다.'}>
        <Row gap={spacing.sm}>
          <Input
            value={port}
            onChangeText={setPort}
            keyboardType="number-pad"
            editable={stopped}
            style={{ width: 120 }}
          />
          <Button
            label="저장"
            variant="secondary"
            compact
            disabled={!stopped || !portValid || portNumber === status.port}
            loading={busy === 'port'}
            onPress={() => void act('port', () => host.update({ port: portNumber }))}
          />
        </Row>
      </Field>
    </Card>
  );
}

function DataCard({ status, stopped, act, busy }: { status: HostStatus; stopped: boolean; act: Act; busy: string | null }) {
  const host = desktopBridge()!.host;
  const { colors } = useTheme();
  return (
    <Card style={{ gap: spacing.md }}>
      <Body style={{ fontWeight: '600' }}>데이터</Body>
      <View style={{ gap: 2 }}>
        <Caption>데이터 폴더 — DB·올린 파일·서명 키</Caption>
        <Body style={{ fontFamily: monoFont, color: colors.text }}>
          {status.dataDir}
        </Body>
      </View>
      <Row gap={spacing.sm} wrap>
        <Button label="폴더 열기" variant="secondary" icon="folder-open-outline" compact onPress={() => void host.openDataFolder()} />
        <Button
          label="다른 폴더 쓰기"
          variant="secondary"
          icon="swap-horizontal"
          compact
          disabled={!stopped}
          loading={busy === 'data-dir'}
          onPress={() => void act('data-dir', () => host.chooseDataFolder())}
        />
        <Button
          label="백업"
          variant="secondary"
          icon="archive-outline"
          compact
          loading={busy === 'backup'}
          onPress={() =>
            void act('backup', async () => {
              const dir = await host.backup();
              if (dir) notifySuccess('백업했습니다.', `${dir}\n\nDB 사본과 blobs 폴더를 담았습니다. 같은 폴더에 다시 백업하면 새 파일만 더해집니다.`);
            })
          }
        />
      </Row>
      <Caption>
        명령줄 서버(npm run serve)로 쓰던 데이터가 있으면 서버를 끈 채 "다른 폴더 쓰기"로 그 폴더(server/data)를
        고르세요. 서명 키도 그 폴더에 있어 로그인이 그대로 이어집니다. 두 서버를 같은 폴더로 동시에 켜지는 마세요.
      </Caption>
    </Card>
  );
}

function LogCard({ running }: { running: boolean }) {
  const host = desktopBridge()!.host;
  const { colors } = useTheme();
  const [lines, setLines] = useState<string[]>([]);

  // 켜져 있는 동안 몇 초마다 새로 읽는다.
  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      const load = () =>
        void host.logs().then((next) => {
          if (!cancelled) setLines(next.slice(-40));
        });
      load();
      const timer = running ? setInterval(load, 3000) : null;
      return () => {
        cancelled = true;
        if (timer) clearInterval(timer);
      };
    }, [host, running]),
  );

  // 지난 실행의 로그는 파일에만 있으므로, 이번에 받은 줄이 없어도 폴더 열기는 보인다.
  return (
    <Card style={{ gap: spacing.sm }}>
      <Row style={{ justifyContent: 'space-between' }} wrap>
        <Body style={{ fontWeight: '600' }}>최근 로그</Body>
        <Button
          label="로그 폴더 열기"
          variant="secondary"
          icon="folder-open-outline"
          compact
          onPress={() => void host.openLogFolder()}
        />
      </Row>
      {lines.length > 0 ? (
        <View style={{ backgroundColor: colors.surfaceAlt, borderRadius: radius.sm, padding: spacing.md }}>
          <Caption style={{ fontFamily: monoFont, color: colors.textMuted, fontSize: fontSize.xs }}>
            {lines.join('\n')}
          </Caption>
        </View>
      ) : null}
      <Caption>
        로그는 server.log 에도 남아 앱을 다시 켜도 볼 수 있습니다. 들어온 사람이 "오류 번호"를 알려 주면 그 파일에서
        같은 reqId 를 찾으세요.
      </Caption>
    </Card>
  );
}
