import * as Clipboard from 'expo-clipboard';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, View } from 'react-native';
import { MAX_NOTE_LENGTH, formatRelativeTime, type InboxNote } from '@listup/shared';
import { ApiError, api } from '../api/client';
import { confirmAction, notifyError, notifySuccess } from '../lib/dialogs';
import { isNewNote, noteUrl, type InboxSeen } from '../lib/inbox-seen';
import { spacing, useTheme } from '../theme';
import { Badge, Body, Button, Caption, Card, Divider, Input, Row } from './ui';

/** 접어 두었을 때 보이는 메모 수 — 메모가 쌓여도 아래 파일 목록이 밀려 내려가지 않게. */
const NOTES_SHOWN = 5;
/** 버튼 이름 · 확인 창에 넣는 메모 앞부분의 길이. */
const PREVIEW_LENGTH = 24;

/**
 * 이 기기에서 보낸 메모 — 「새로 옴」에서 뺀다. 폴더를 오가며 이 칸이 다시 그려져도 잊지 않게 모듈에 둔다
 * (화면을 떠나면 본 시각이 올라가므로 앱을 다시 열 때까지 기억할 필요는 없다).
 */
const sentHere = new Set<string>();

function preview(body: string): string {
  const line = body.trim().replace(/\s+/g, ' ');
  return line.length > PREVIEW_LENGTH ? `${line.slice(0, PREVIEW_LENGTH)}…` : line;
}

/**
 * 내 파일함의 글 · 링크 — 한 줄 적어 보내면 내 다른 기기에서 바로 보인다(`/inbox/notes`, 본인만).
 * 파일로 두지 않아 목록 한 번에 내용까지 온다. 메모를 주지 않는 옛 서버(404)에서는 칸 자체를 숨긴다.
 *
 * `reloadKey` 가 바뀌면 다시 읽는다 — 화면이 파일 목록을 새로 받을 때(당겨서 새로고침 · 돌아옴) 함께 따라간다.
 */
export function InboxNotes({
  seen,
  reloadKey,
  onNewest,
}: {
  /** 이번 방문의 기준 — 이보다 뒤에 온 메모에 「새로 옴」. */
  seen: InboxSeen | null;
  reloadKey: unknown;
  /** 받은 메모 가운데 가장 새 시각 — 화면이 본 시각을 올릴 때 쓴다. */
  onNewest?: (createdAt: number) => void;
}) {
  const { colors } = useTheme();
  const [notes, setNotes] = useState<InboxNote[] | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const onNewestRef = useRef(onNewest);
  onNewestRef.current = onNewest;
  // 늦게 온 이전 응답이 방금 보낸 · 지운 뒤의 목록을 덮지 않게.
  const requestId = useRef(0);

  const load = useCallback(async () => {
    const id = ++requestId.current;
    try {
      const result = await api.listNotes();
      if (id !== requestId.current) return;
      // 서버가 새것부터 주지만 순서를 여기서도 지킨다 — 맨 위가 방금 온 것이어야 한다.
      const sorted = [...result.notes].sort((a, b) => b.createdAt - a.createdAt);
      setNotes(sorted);
      if (sorted.length > 0) onNewestRef.current?.(sorted[0].createdAt);
    } catch (err) {
      if (id !== requestId.current) return;
      // 메모가 없는 옛 서버 — 조용히 숨긴다. 그 밖의 실패(연결 끊김 등)는 파일 목록 쪽이 이미 알리므로 보던 것을 둔다.
      if (err instanceof ApiError && err.status === 404) setUnsupported(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      const { note } = await api.addNote(body);
      sentHere.add(note.id);
      setText('');
      requestId.current += 1;
      setNotes((prev) => [note, ...(prev ?? []).filter((item) => item.id !== note.id)]);
      onNewestRef.current?.(note.createdAt);
      notifySuccess('보냈습니다.', '내 다른 기기의 내 파일함에서 보입니다.');
    } catch (err) {
      notifyError('보내지 못했습니다.', err instanceof ApiError ? err.message : undefined);
    } finally {
      setSending(false);
    }
  };

  const copy = async (note: InboxNote) => {
    try {
      await Clipboard.setStringAsync(note.body);
      notifySuccess('복사했습니다.', preview(note.body));
    } catch {
      notifyError('복사하지 못했습니다.');
    }
  };

  const open = async (url: string) => {
    try {
      await Linking.openURL(url);
    } catch {
      notifyError('링크를 열지 못했습니다.', url);
    }
  };

  const remove = async (note: InboxNote) => {
    if (busyId) return;
    const ok = await confirmAction({
      title: '이 메모를 지울까요?',
      message: `${preview(note.body)} — 내 모든 기기에서 사라지고 되돌릴 수 없습니다.`,
      confirmLabel: '지우기',
      destructive: true,
    });
    if (!ok) return;
    setBusyId(note.id);
    try {
      await api.deleteNote(note.id);
      requestId.current += 1;
      setNotes((prev) => (prev ?? []).filter((item) => item.id !== note.id));
      notifySuccess('메모를 지웠습니다.');
    } catch (err) {
      // 다른 기기에서 이미 지웠다(404) — 목록을 맞추기만 한다.
      if (err instanceof ApiError && err.status === 404) void load();
      else notifyError('지우지 못했습니다.', err instanceof ApiError ? err.message : undefined);
    } finally {
      setBusyId(null);
    }
  };

  if (unsupported) return null;

  const all = notes ?? [];
  const shown = expanded ? all : all.slice(0, NOTES_SHOWN);
  const hidden = all.length - NOTES_SHOWN;

  return (
    <Card style={{ gap: spacing.md }}>
      <View style={{ gap: spacing.xs }}>
        <Body style={{ fontWeight: '600', color: colors.text }}>글 · 링크 보내기</Body>
        <Row gap={spacing.sm}>
          <Input
            value={text}
            onChangeText={setText}
            placeholder="나에게 보낼 글이나 링크"
            accessibilityLabel="나에게 보낼 글"
            maxLength={MAX_NOTE_LENGTH}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!sending}
            returnKeyType="send"
            // 보낸 뒤에도 칸에 머문다 — 메신저처럼 이어서 적는다.
            blurOnSubmit={false}
            onSubmitEditing={() => void send()}
            style={{ flex: 1 }}
          />
          <Button
            label="보내기"
            icon="send-outline"
            onPress={() => void send()}
            loading={sending}
            disabled={!text.trim()}
          />
        </Row>
        {text.length >= MAX_NOTE_LENGTH ? <Caption>메모는 {MAX_NOTE_LENGTH}자까지 보낼 수 있습니다.</Caption> : null}
      </View>

      {shown.length > 0 ? (
        <View role="list" aria-label="메모">
          {shown.map((note, index) => {
            const url = noteUrl(note.body);
            const name = preview(note.body);
            return (
              <View key={note.id} role="listitem">
                {index > 0 ? <Divider /> : null}
                <View style={{ gap: spacing.xs, paddingVertical: spacing.sm }}>
                  <Body selectable numberOfLines={expanded ? undefined : 4} style={{ color: colors.text }}>
                    {note.body}
                  </Body>
                  <Row gap={spacing.sm} wrap style={{ justifyContent: 'space-between' }}>
                    <Row gap={spacing.sm}>
                      <Caption>{formatRelativeTime(note.createdAt)}</Caption>
                      {isNewNote(note, seen, sentHere) ? <Badge label="새로 옴" tone="accent" /> : null}
                    </Row>
                    <Row gap={spacing.xs} wrap>
                      <Button
                        label="복사"
                        accessibilityLabel={`메모 ${name} 복사`}
                        icon="copy-outline"
                        variant="ghost"
                        compact
                        onPress={() => void copy(note)}
                      />
                      {url ? (
                        <Button
                          label="열기"
                          accessibilityLabel={`메모 ${name} 열기`}
                          icon="open-outline"
                          variant="ghost"
                          compact
                          onPress={() => void open(url)}
                        />
                      ) : null}
                      <Button
                        label="지우기"
                        accessibilityLabel={`메모 ${name} 지우기`}
                        icon="trash-outline"
                        variant="ghost"
                        compact
                        onPress={() => void remove(note)}
                        disabled={busyId !== null}
                        loading={busyId === note.id}
                      />
                    </Row>
                  </Row>
                </View>
              </View>
            );
          })}
        </View>
      ) : notes !== null ? (
        <Caption>폰에서 본 주소나 짧은 글을 적어 보내면 PC 에서 바로 복사할 수 있습니다. 나만 봅니다.</Caption>
      ) : null}

      {hidden > 0 ? (
        <Button
          label={expanded ? '메모 접기' : `메모 ${hidden}개 더 보기`}
          icon={expanded ? 'chevron-up' : 'chevron-down'}
          variant="ghost"
          compact
          onPress={() => setExpanded((prev) => !prev)}
        />
      ) : null}
    </Card>
  );
}
