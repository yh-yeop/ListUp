import * as Clipboard from 'expo-clipboard';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, View } from 'react-native';
import { DEVICE_LINK_TTL_MS, type DeviceLinkIssued } from '@listup/shared';
import {
  Body,
  Button,
  Caption,
  Card,
  Chip,
  ChipGroup,
  ErrorNotice,
  Loading,
  Notice,
  Screen,
  Subtitle,
  Title,
} from '../src/components/ui';
import { QrCode } from '../src/components/QrCode';
import { ApiError, api } from '../src/api/client';
import { isOwnHostUrl, useHostStatus } from '../src/lib/desktop';
import { notifySuccess } from '../src/lib/dialogs';
import { deviceLinkUrl, formatRemaining, linkAddresses } from '../src/lib/pure/device-link';
import { isLocalNetworkAddress } from '../src/lib/pure/server-address';
import { useAuth } from '../src/state/auth';
import { serverUrl } from '../src/state/servers';
import { monoFont, spacing, useTheme } from '../src/theme';

/** 만든 코드를 다른 기기가 썼는지 묻는 간격. */
const POLL_MS = 2_000;

/**
 * 내 기기 연결 — 이 기기가 일회용 코드를 만들어 QR 로 보여 주고, 다른 기기(폰)가 찍으면 같은 계정으로 들어온다.
 * QR 에는 서버 주소와 코드, 같은 서버의 다른 주소(집·밖)가 함께 들어 있다(lib/pure/device-link.ts).
 */
export default function LinkDeviceScreen() {
  const { colors } = useTheme();
  const { activeServer } = useAuth();
  const host = useHostStatus();

  const [link, setLink] = useState<DeviceLinkIssued | null>(null);
  const [used, setUsed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [picked, setPicked] = useState<string | null>(null);

  // 지금 붙어 있는 주소. 같은 오리진으로 빌드한 웹이면 주소가 '' 라 지금 사이트를 쓴다.
  const current = activeServer
    ? serverUrl(activeServer) || (Platform.OS === 'web' ? window.location.origin : null)
    : null;
  const addresses = useMemo(() => {
    // 이 PC 가 서버면 PC 앱이 아는 주소(공유기 안·터널)를 함께 건넨다 — localhost 는 폰에서 폰 자신이다.
    const own =
      host &&
      host.state === 'running' &&
      current &&
      (isOwnHostUrl(current, host) || host.lanUrls.includes(current) || host.tunnel.url === current);
    return linkAddresses({
      current,
      lanUrls: own ? host.lanUrls : [],
      tunnelUrl: own && host.tunnel.state === 'on' ? host.tunnel.url : null,
      isLocal: isLocalNetworkAddress,
    });
  }, [current, host]);
  const selected = addresses.find((item) => item.url === picked) ?? addresses[0] ?? null;

  const create = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const issued = await api.createDeviceLink();
      setLink(issued);
      setUsed(false);
      setNow(Date.now());
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setUnsupported(true);
      else setError(err instanceof Error ? err.message : '연결 코드를 만들지 못했습니다.');
    } finally {
      setBusy(false);
    }
  }, []);

  // 화면을 열면 바로 만든다 — QR 을 보려고 들어온 화면이다.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void create();
  }, [create]);

  const expired = link !== null && now >= link.expiresAt;
  const waiting = link !== null && !used && !expired;

  // 남은 시간 표시와, 다른 기기가 연결했는지 확인.
  useEffect(() => {
    if (!waiting || !link) return;
    const tick = setInterval(() => setNow(Date.now()), 1_000);
    const poll = setInterval(() => {
      void api
        .deviceLinkStatus(link.id)
        .then((result) => {
          if (result.status !== 'used') return;
          setUsed(true);
          notifySuccess('기기를 연결했습니다.', '그 기기에서 내 파일함이 열립니다.');
        })
        .catch(() => undefined);
    }, POLL_MS);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [waiting, link]);

  const qrValue =
    link && selected
      ? deviceLinkUrl(
          selected.url,
          link.code,
          addresses.filter((item) => item.url !== selected.url).map((item) => item.url),
        )
      : null;

  const copy = async () => {
    if (!qrValue) return;
    await Clipboard.setStringAsync(qrValue);
    notifySuccess('연결 링크를 복사했습니다.', '내 기기에서만 여세요.');
  };

  if (unsupported) {
    return (
      <Screen>
        <Title>내 기기 연결</Title>
        <Notice tone="warning" title="서버 업데이트가 필요합니다">
          <Caption>이 서버는 기기 연결을 지원하지 않습니다. 서버를 최신 버전으로 올리면 쓸 수 있습니다.</Caption>
        </Notice>
      </Screen>
    );
  }

  return (
    <Screen>
      <View style={{ gap: spacing.sm }}>
        <Title>내 기기 연결</Title>
        <Subtitle>
          폰의 카메라로 아래 QR 을 찍으면 주소와 비밀번호 없이 같은 계정으로 들어옵니다. 들어오면 내 파일함이 바로 열립니다.
        </Subtitle>
      </View>
      {error ? <ErrorNotice message={error} onRetry={() => void create()} /> : null}

      {addresses.length === 0 ? (
        <Notice tone="warning" title="다른 기기가 들어올 주소가 없습니다">
          <Caption>
            지금 주소는 이 기기에서만 열립니다. PC 앱에서 서버를 켜거나, 같은 와이파이 주소·공개 주소로 들어온 뒤 다시 열어 주세요.
          </Caption>
        </Notice>
      ) : null}

      {used ? (
        <Notice tone="success" title="기기를 연결했습니다">
          <Caption>그 기기에서 내 파일함이 열립니다. 올린 파일은 양쪽에서 바로 보입니다.</Caption>
        </Notice>
      ) : null}

      {/* 들어올 주소가 없으면 보일 QR 도 없다 — 빈 카드를 남기지 않는다. */}
      {selected ? (
        <Card style={{ gap: spacing.md, alignItems: 'center' }}>
          {addresses.length > 1 ? (
            <View style={{ gap: spacing.xs, alignSelf: 'stretch' }}>
              <Caption>폰이 지금 어디에 있나요?</Caption>
              <ChipGroup accessibilityLabel="연결할 주소">
                {addresses.map((item) => (
                  <Chip
                    key={item.url}
                    label={item.kind === 'public' ? '어디서나' : '같은 와이파이'}
                    accessibilityLabel={`${item.kind === 'public' ? '어디서나' : '같은 와이파이'} ${item.url}`}
                    active={selected?.url === item.url}
                    onPress={() => setPicked(item.url)}
                  />
                ))}
              </ChipGroup>
            </View>
          ) : null}

          {busy && !link ? <Loading label="연결 코드 만드는 중…" /> : null}

          {qrValue && waiting ? (
            <>
              <QrCode value={qrValue} size={280} label="기기 연결 QR 코드" />
              <Body style={{ color: colors.text }}>남은 시간 {formatRemaining(link.expiresAt - now)}</Body>
            </>
          ) : null}

          <Body style={{ fontFamily: monoFont, fontSize: 12, color: colors.textFaint }} selectable>
            {selected.url}
          </Body>

          {expired && !used ? <Caption>코드가 만료됐습니다. 새로 만들어 주세요.</Caption> : null}

          {link && (expired || used) ? (
            <Button
              label={used ? '다른 기기 더 연결' : '새 QR 만들기'}
              icon="refresh"
              onPress={() => void create()}
              loading={busy}
              full
            />
          ) : null}

          {qrValue && waiting ? (
            <Button label="연결 링크 복사" icon="copy-outline" variant="secondary" onPress={() => void copy()} full />
          ) : null}
        </Card>
      ) : null}

      {selected ? (
        <Caption>
          코드는 {Math.round(DEVICE_LINK_TTL_MS / 60_000)}분 동안 한 번만 쓸 수 있습니다. 이 QR 이나 링크를 연 기기는 내 계정으로
          들어오니 다른 사람에게 보내지 마세요. 연결한 기기는 「내 정보」의 「다른 기기 모두 로그아웃」으로 한 번에 끊을 수 있습니다.
        </Caption>
      ) : null}
    </Screen>
  );
}
