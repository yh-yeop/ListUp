import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useId, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { formatRelativeTime } from '@listup/shared';
import {
  Badge,
  Body,
  Button,
  Caption,
  Card,
  EmptyState,
  ErrorNotice,
  HelpLink,
  IconButton,
  Row,
  Screen,
  Subtitle,
  Title,
  describedBy,
} from '../src/components/ui';
import { AppVersion } from '../src/components/AppVersion';
import { HostCard } from '../src/components/HostCard';
import { credentialsSupported, loadLogin } from '../src/lib/credentials';
import { discoverLanServers, lanDiscoverySupported, newFoundServers, type FoundServer } from '../src/lib/lan-discovery';
import { entryAddresses } from '../src/lib/pure/server-address';
import { useHostStatus } from '../src/lib/desktop';
import { useTelemetryConsent } from '../src/lib/telemetry';
import { openReleasePage, updateChecksEnabled } from '../src/lib/updates';
import { useAuth } from '../src/state/auth';
import {
  checkServer,
  describeUrl,
  isDefaultServer,
  ServerCheckError,
  serverTitle,
  serverUrl,
  type ServerCheck,
  type ServerEntry,
} from '../src/state/servers';
import { monoFont, spacing, useTheme } from '../src/theme';

/** 이 기기가 기억하는 서버 목록. 로그인 전후 모두 들어올 수 있다. */
export default function ServersScreen() {
  const { servers, activeServer, switchServer, saveServer } = useAuth();
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const checks = useServerChecks(servers);
  const savedLogins = useSavedLogins(servers);
  // PC 앱이면 이 PC 에서 서버를 여는 카드를 맨 위에.
  const hostStatus = useHostStatus();
  const { colors } = useTheme();
  const telemetry = useTelemetryConsent();
  const lan = useLanDiscovery();
  // 이미 기억한 서버는 뺀다 — 주소가 같거나, 연결 확인에서 받은 식별값이 같으면 같은 서버다.
  const found = newFoundServers(
    lan.found,
    servers.map((entry) => {
      const check = checks[entry.id];
      return {
        addresses: [serverUrl(entry), ...entryAddresses(entry)],
        instanceId: entry.instanceId ?? (check?.status === 'ok' ? check.instanceId : null),
      };
    }),
  );

  const addFound = async (server: FoundServer) => {
    if (switchingId) return;
    setError(null);
    setSwitchingId(server.url);
    try {
      // 서버 추가 화면에서 주소를 넣은 것과 같다 — 들어가면 _layout 이 로그인·가입으로 보낸다.
      const id = await saveServer({ url: server.url, label: null });
      await switchServer(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '서버를 더하지 못했습니다.');
      setSwitchingId(null);
    }
  };

  const choose = async (entry: ServerEntry) => {
    if (switchingId) return;
    setError(null);
    setSwitchingId(entry.id);
    try {
      // 성공하면 _layout 이 스택을 비우고 그 서버로 들여보낸다.
      await switchServer(entry.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '서버를 바꾸지 못했습니다.');
      setSwitchingId(null);
      // 앱이 서버보다 오래돼 들어갈 수 없다 — 업데이트가 꼭 필요하므로 릴리즈 페이지를 바로 연다.
      if (err instanceof ServerCheckError && err.check.status === 'app-older' && updateChecksEnabled()) {
        void openReleasePage();
      }
    }
  };

  return (
    <Screen>
      <View style={{ gap: spacing.sm }}>
        <Title>서버</Title>
        <Subtitle>
          들어갈 서버를 고릅니다. 계정은 서버마다 따로이고, 한 번 로그인한 서버는 다시 고를 때
          로그인하지 않아도 됩니다.
        </Subtitle>
      </View>

      {error ? <ErrorNotice message={error} /> : null}

      {hostStatus ? <HostCard status={hostStatus} /> : null}

      {lan.supported ? (
        <LanServers
          found={found}
          scanning={lan.scanning}
          noNetwork={lan.noNetwork}
          busyUrl={switchingId}
          disabled={switchingId !== null}
          onAdd={(server) => void addFound(server)}
          onRescan={lan.rescan}
        />
      ) : null}

      {servers.length === 0 ? (
        <EmptyState
          icon="server-outline"
          title="아직 기억하는 서버가 없습니다"
          description="서버 추가로 들어갈 ListUp 서버의 주소를 넣으세요. 주소는 초대 코드를 준 사람에게 받습니다. 초대 링크를 받았다면 그 링크를 열면 서버가 저절로 더해집니다."
          action={<HelpLink label="서버·초대가 뭔가요? 사용법 보기" />}
        />
      ) : (
        <View style={{ gap: spacing.md }}>
          {servers.map((entry) => (
            <ServerCard
              key={entry.id}
              entry={entry}
              active={entry.id === activeServer?.id}
              check={checks[entry.id]}
              hasSavedLogin={savedLogins.has(entry.id)}
              switching={switchingId === entry.id}
              disabled={switchingId !== null}
              onPress={() => void choose(entry)}
            />
          ))}
        </View>
      )}

      <Button
        label="서버 추가"
        // 처음이면 이것이 할 일이다.
        variant={servers.length === 0 && found.length === 0 ? 'primary' : 'secondary'}
        icon="add"
        onPress={() => router.push('/server')}
        disabled={switchingId !== null}
      />

      {/* 로그인 전에도 이 앱의 버전과 업데이트를 볼 수 있게 — 설치형 클라이언트의 첫 화면이다. */}
      <AppVersion />

      {/* 실행 기록(내부 분석용) 설정 — 로그인하지 않아도 끄고 지울 수 있게 첫 화면에도 둔다. */}
      <Pressable
        onPress={() => router.push('/telemetry')}
        accessibilityRole="button"
        accessibilityLabel="실행 기록 설정 열기"
        style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
      >
        <Row style={{ justifyContent: 'space-between' }}>
          <Caption>실행 기록</Caption>
          <Row gap={spacing.xs}>
            <Caption>{telemetry.ready ? (telemetry.consent === 'granted' ? '켜짐' : '꺼짐') : ''}</Caption>
            <Ionicons name="chevron-forward" size={14} color={colors.textFaint} />
          </Row>
        </Row>
      </Pressable>
    </Screen>
  );
}

/**
 * 목록을 열 때마다 서버마다 연결을 확인한다 — 마인크래프트 서버 목록이 서버마다 핑을 보내듯.
 * 눌러 보기 전에 꺼진 서버와 버전이 다른 서버를 알 수 있다.
 */
function useServerChecks(servers: ServerEntry[]): Record<string, ServerCheck> {
  const [checks, setChecks] = useState<Record<string, ServerCheck>>({});
  const serversRef = useRef(servers);
  serversRef.current = servers;
  // 목록 저장(마지막 접속 시각 등)마다 다시 확인하지 않게, 서버나 주소가 바뀔 때만 다시 한다.
  const targetsKey = servers.map((entry) => `${entry.id} ${serverUrl(entry)}`).join('\n');

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      setChecks({});
      for (const entry of serversRef.current) {
        void checkServer(serverUrl(entry)).then((result) => {
          if (!cancelled) setChecks((prev) => ({ ...prev, [entry.id]: result }));
        });
      }
      return () => {
        cancelled = true;
      };
    }, [targetsKey]),
  );

  return checks;
}

/**
 * 같은 와이파이의 서버 찾기(lib/lan-discovery.ts) — 목록을 열 때마다 한 번 훑는다. 화면을 떠나면 멈춘다.
 * 찾은 것은 바로바로 보인다(다 훑기를 기다리지 않는다).
 */
function useLanDiscovery() {
  const supported = lanDiscoverySupported();
  const [found, setFound] = useState<FoundServer[]>([]);
  const [scanning, setScanning] = useState(false);
  const [noNetwork, setNoNetwork] = useState(false);
  const [round, setRound] = useState(0);

  useFocusEffect(
    useCallback(() => {
      if (!supported) return;
      const controller = new AbortController();
      setFound([]);
      setNoNetwork(false);
      setScanning(true);
      void discoverLanServers((server) => {
        setFound((prev) => (prev.some((s) => s.url === server.url) ? prev : [...prev, server]));
      }, controller.signal).then((result) => {
        if (controller.signal.aborted) return;
        setScanning(false);
        setNoNetwork(result.status === 'no-network');
      });
      return () => controller.abort();
    }, [supported, round]),
  );

  return { supported, found, scanning, noNetwork, rescan: () => setRound((n) => n + 1) };
}

function LanServers({
  found,
  scanning,
  noNetwork,
  busyUrl,
  disabled,
  onAdd,
  onRescan,
}: {
  found: FoundServer[];
  scanning: boolean;
  noNetwork: boolean;
  busyUrl: string | null;
  disabled: boolean;
  onAdd: (server: FoundServer) => void;
  onRescan: () => void;
}) {
  const { colors } = useTheme();
  // 찾은 것이 없고 다 훑었으면 자리를 차지하지 않게 한 줄만.
  if (!scanning && found.length === 0) {
    return (
      <Row style={{ justifyContent: 'space-between' }}>
        <Caption style={{ flexShrink: 1 }}>
          {noNetwork
            ? '와이파이에 연결하면 같은 네트워크의 서버를 찾아 드립니다.'
            : '같은 와이파이에서 찾은 서버가 없습니다.'}
        </Caption>
        <Button label="다시 찾기" variant="ghost" compact icon="refresh" onPress={onRescan} disabled={disabled} />
      </Row>
    );
  }
  return (
    <View style={{ gap: spacing.sm }}>
      <Row gap={spacing.sm}>
        <Body style={{ fontWeight: '600' }}>같은 와이파이에서 찾은 서버</Body>
        {scanning ? <ActivityIndicator size="small" color={colors.accent} accessibilityLabel="서버를 찾는 중" /> : null}
      </Row>
      {found.length === 0 ? <Caption>같은 네트워크에서 서버를 찾는 중…</Caption> : null}
      {found.map((server) => {
        const address = describeUrl(server.url);
        const title = server.name ?? address;
        return (
          <Card key={server.url}>
            <Row style={{ justifyContent: 'space-between' }}>
              <View style={{ flexShrink: 1, gap: spacing.xs }}>
                <Body style={{ fontWeight: '600' }} numberOfLines={1}>
                  {title}
                </Body>
                <Caption numberOfLines={1} style={{ fontFamily: monoFont, color: colors.textMuted }}>
                  {title === address ? '' : `${address} · `}
                  {server.version ? `v${server.version}` : 'ListUp 서버'}
                </Caption>
              </View>
              <Button
                label="추가"
                icon="add"
                compact
                onPress={() => onAdd(server)}
                loading={busyUrl === server.url}
                disabled={disabled}
                accessibilityLabel={`${title} 서버 추가`}
              />
            </Row>
          </Card>
        );
      })}
    </View>
  );
}

/** 로그인 정보를 저장해 둔 서버. 목록을 열 때마다 다시 읽는다. */
function useSavedLogins(servers: ServerEntry[]): Set<string> {
  const [saved, setSaved] = useState<Set<string>>(new Set());
  const serversRef = useRef(servers);
  serversRef.current = servers;
  const idsKey = servers.map((entry) => entry.id).join(' ');

  useFocusEffect(
    useCallback(() => {
      if (!credentialsSupported()) return;
      let cancelled = false;
      void Promise.all(
        serversRef.current.map(async (entry) => ((await loadLogin(entry.id)) ? entry.id : null)),
      ).then((ids) => {
        if (!cancelled) setSaved(new Set(ids.filter((id): id is string => id !== null)));
      });
      return () => {
        cancelled = true;
      };
    }, [idsKey]),
  );

  return saved;
}

const CHECK_BADGE: Record<
  ServerCheck['status'],
  { label: string; tone: 'success' | 'warning' | 'danger' }
> = {
  ok: { label: '연결됨', tone: 'success' },
  unreachable: { label: '닿지 않음', tone: 'warning' },
  'server-older': { label: '서버가 오래됨', tone: 'danger' },
  'app-older': { label: '앱 업데이트 필요', tone: 'danger' },
};

function ServerCard({
  entry,
  active,
  check,
  hasSavedLogin,
  switching,
  disabled,
  onPress,
}: {
  entry: ServerEntry;
  active: boolean;
  /** 아직 확인 중이면 undefined. */
  check: ServerCheck | undefined;
  hasSavedLogin: boolean;
  switching: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const title = serverTitle(entry);
  const address = describeUrl(serverUrl(entry));
  // 이름을 붙이지 않은 서버는 제목이 곧 주소라 한 번만 보여준다.
  const showAddress = title !== address;
  const status = entry.token && entry.user ? `${entry.user.displayName} 님으로 로그인됨` : '로그인 안 됨';
  const lastUsed = entry.lastUsedAt ? ` · ${formatRelativeTime(entry.lastUsedAt)}` : '';
  const session = `${status}${hasSavedLogin ? ' · 계정 저장됨' : ''}${lastUsed}`;
  const id = useId();

  return (
    <Card padded={false} style={active ? { borderColor: colors.accent } : undefined}>
      <Row style={{ alignItems: 'stretch' }} gap={0}>
        <Pressable
          onPress={onPress}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel={`${title} 서버로 들어가기`}
          {...describedBy(
            [`${id}-current`, `${id}-check`, `${id}-session`],
            [active ? '현재' : null, check ? CHECK_BADGE[check.status].label : null, session].filter(Boolean).join(' · '),
          )}
          accessibilityState={{ selected: active, busy: switching, disabled }}
          style={({ pressed }) => ({
            flex: 1,
            padding: spacing.lg,
            gap: spacing.xs,
            opacity: pressed ? 0.6 : 1,
          })}
        >
          <Row gap={spacing.sm} wrap>
            <Body style={{ fontWeight: '600', flexShrink: 1 }} numberOfLines={1}>
              {title}
            </Body>
            {active ? <Badge id={`${id}-current`} label="현재" tone="accent" /> : null}
            {isDefaultServer(entry) ? <Badge label="기본" /> : null}
            {check ? (
              <Badge id={`${id}-check`} label={CHECK_BADGE[check.status].label} tone={CHECK_BADGE[check.status].tone} />
            ) : null}
            {switching ? <ActivityIndicator size="small" color={colors.accent} /> : null}
          </Row>
          {showAddress ? (
            <Caption numberOfLines={1} style={{ fontFamily: monoFont, color: colors.textMuted }}>
              {address}
            </Caption>
          ) : null}
          <Caption id={`${id}-session`}>{session}</Caption>
        </Pressable>
        <View style={{ justifyContent: 'center', paddingRight: spacing.sm, flexDirection: 'row', alignItems: 'center' }}>
          {/* 닿지 않거나 버전이 다르면 무엇을 확인할지 알려 주는 화면으로. */}
          {check && check.status !== 'ok' ? (
            <IconButton
              icon="medkit-outline"
              label={`${title} 연결 문제 해결`}
              onPress={() => router.push({ pathname: '/troubleshoot', params: { url: serverUrl(entry) } })}
            />
          ) : null}
          <IconButton
            icon="settings-outline"
            label={`${title} 서버 설정`}
            onPress={() => router.push({ pathname: '/server', params: { id: entry.id } })}
          />
        </View>
      </Row>
    </Card>
  );
}
