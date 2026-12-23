import Ionicons from '@expo/vector-icons/Ionicons';
import { memo, type ReactNode } from 'react';
import { ActivityIndicator, Platform, Pressable, Text, View } from 'react-native';
import { formatBytes, formatRelativeTime, type DirEntry, type FileEntry } from '@listup/shared';
import { previewKind } from '../lib/pure/preview';
import { fontSize, spacing, useTheme } from '../theme';
import { Badge, Button, Caption, Divider, IconButton, Row } from './ui';

export type DirAction = 'open' | 'download' | 'menu' | 'copyPath' | 'rename' | 'remove';
export type FileAction = 'open' | 'download' | 'menu' | 'copyPath' | 'versions' | 'rename' | 'remove' | 'toggle';

/** 웹에서 칠한 줄을 화면 가운데로 — 긴 폴더에서 찾은 파일이 아래에 묻히지 않게. 앱은 그대로 둔다. */
function scrollIntoViewOnWeb(node: unknown) {
  if (Platform.OS !== 'web' || !node) return;
  (node as { scrollIntoView?: (options: object) => void }).scrollIntoView?.({ block: 'center' });
}

/**
 * 목록의 한 줄 — 누르는 넓은 자리(`onPress`)와 오른쪽 버튼들(`actions`)을 **나란히** 둔다. 버튼을 누르는 줄 안에 넣으면
 * 버튼 안의 버튼이 되어, 스크린리더가 안쪽 버튼을 건너뛰거나 줄 이름에 섞어 읽는다.
 */
export function PressableRow({
  onPress,
  accessibilityLabel,
  children,
  actions,
}: {
  onPress: () => void;
  accessibilityLabel: string;
  children: ReactNode;
  actions: ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <Row gap={spacing.md} style={{ paddingRight: spacing.lg }}>
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        style={({ pressed }) => ({
          flex: 1,
          // 오른쪽 버튼이 더 높아도 줄의 위아래 끝까지 눌리게.
          alignSelf: 'stretch',
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.md,
          paddingVertical: spacing.md,
          paddingLeft: spacing.lg,
          backgroundColor: pressed ? colors.surfaceAlt : 'transparent',
        })}
      >
        {children}
      </Pressable>
      {actions}
    </Row>
  );
}

function RowText({ name, about, strong }: { name: string; about: string; strong?: boolean }) {
  const { colors } = useTheme();
  return (
    <View style={{ flex: 1 }}>
      <Text
        numberOfLines={1}
        ellipsizeMode="middle"
        style={{ color: colors.text, fontSize: fontSize.md, fontWeight: strong ? '500' : undefined }}
      >
        {name}
      </Text>
      <Caption>{about}</Caption>
    </View>
  );
}

/**
 * ⋯ 로 펼친 행 동작. 좁은 폰에서 아이콘 넷이 이름을 가려, 행에는 받기와 ⋯ 만 두고 나머지는 여기 글자로 보인다.
 * 왼쪽은 행의 이름 줄에 맞춘다(행 여백 + 아이콘 20 + 간격).
 */
function RowMenu({ children }: { children: ReactNode }) {
  return (
    <Row
      gap={spacing.sm}
      wrap
      style={{ paddingLeft: spacing.lg + 20 + spacing.md, paddingRight: spacing.lg, paddingBottom: spacing.md }}
    >
      {children}
    </Row>
  );
}

// 아래 줄들은 memo 다 — 하나를 고르거나 메뉴를 펼칠 때 수백 줄을 다시 그리지 않게. onAction 은 렌더마다 바뀌지 않는
// 함수를 넘겨야 한다.

/** 폴더 한 줄. */
export const DirRow = memo(function DirRow({
  dir,
  divider,
  isNew,
  busy,
  menuOpen,
  canEdit,
  onAction,
}: {
  dir: DirEntry;
  /** 위에 구분선을 그릴지. */
  divider: boolean;
  /** 안에 새로 온 파일이 있는지(내 파일함). */
  isNew: boolean;
  /** 받는 중 · 지우는 중. */
  busy: boolean;
  menuOpen: boolean;
  canEdit: boolean;
  onAction: (action: DirAction, dir: DirEntry) => void;
}) {
  const { colors } = useTheme();
  return (
    <View>
      {divider ? <Divider /> : null}
      <PressableRow
        onPress={() => onAction('open', dir)}
        accessibilityLabel={`${dir.name} 폴더 열기`}
        actions={
          <>
            {busy ? (
              <ActivityIndicator size="small" color={colors.textMuted} />
            ) : (
              <IconButton
                icon="download-outline"
                label={`${dir.name} 폴더를 zip 으로 받기`}
                onPress={() => onAction('download', dir)}
              />
            )}
            <IconButton
              icon="ellipsis-horizontal"
              label={`${dir.name} 폴더 더보기`}
              expanded={menuOpen}
              onPress={() => onAction('menu', dir)}
            />
          </>
        }
      >
        <Ionicons name="folder" size={20} color={colors.accent} />
        <RowText name={dir.name} about={`파일 ${dir.fileCount}개 · ${formatBytes(dir.totalSize)}`} strong />
        {isNew ? <Badge label="새로 옴" tone="accent" /> : null}
      </PressableRow>
      {menuOpen ? (
        <RowMenu>
          <Button
            label="경로 복사"
            accessibilityLabel={`${dir.name} 폴더 경로 복사`}
            icon="copy-outline"
            variant="secondary"
            compact
            onPress={() => onAction('copyPath', dir)}
          />
          {canEdit ? (
            <>
              <Button
                label="이름 변경"
                accessibilityLabel={`${dir.name} 폴더 이름 변경`}
                icon="create-outline"
                variant="secondary"
                compact
                onPress={() => onAction('rename', dir)}
              />
              <Button
                label="삭제"
                accessibilityLabel={`${dir.name} 폴더 삭제`}
                icon="trash-outline"
                variant="danger"
                compact
                onPress={() => onAction('remove', dir)}
              />
            </>
          ) : null}
        </RowMenu>
      ) : null}
    </View>
  );
});

/** 파일 한 줄. */
export const FileRow = memo(function FileRow({
  file,
  divider,
  isNew,
  busy,
  menuOpen,
  highlighted,
  canEdit,
  hasVersions,
  onAction,
}: {
  file: FileEntry;
  divider: boolean;
  isNew: boolean;
  busy: boolean;
  menuOpen: boolean;
  /** 찾기 결과에서 「있는 폴더 열기」로 온 줄 — 잠시 칠하고 화면 안으로(웹). */
  highlighted: boolean;
  canEdit: boolean;
  /** 과거 시점 보기에서는 버전을 열지 않는다. */
  hasVersions: boolean;
  onAction: (action: FileAction, file: FileEntry) => void;
}) {
  const { colors } = useTheme();
  return (
    <View>
      {divider ? <Divider /> : null}
      <View
        ref={highlighted ? scrollIntoViewOnWeb : undefined}
        style={{ backgroundColor: highlighted ? colors.accentSoft : undefined }}
      >
        <PressableRow
          onPress={() => onAction('open', file)}
          accessibilityLabel={`${file.name} ${previewKind(file) ? '미리 보기' : '내려받기'}`}
          actions={
            busy ? (
              <ActivityIndicator size="small" color={colors.textMuted} />
            ) : (
              <>
                <IconButton
                  icon="download-outline"
                  label={`${file.name} 내려받기`}
                  onPress={() => onAction('download', file)}
                />
                <IconButton
                  icon="ellipsis-horizontal"
                  label={`${file.name} 더보기`}
                  expanded={menuOpen}
                  onPress={() => onAction('menu', file)}
                />
              </>
            )
          }
        >
          <Ionicons name={iconForMime(file.mimeType)} size={20} color={colors.textMuted} />
          <RowText name={file.name} about={`${formatBytes(file.size)} · ${formatRelativeTime(file.updatedAt)}`} />
          {isNew ? <Badge label="새로 옴" tone="accent" /> : null}
        </PressableRow>
      </View>
      {menuOpen ? (
        <RowMenu>
          <Button
            label="경로 복사"
            accessibilityLabel={`${file.name} 경로 복사`}
            icon="copy-outline"
            variant="secondary"
            compact
            onPress={() => onAction('copyPath', file)}
          />
          {hasVersions ? (
            <Button
              label="버전"
              accessibilityLabel={`${file.name} 버전`}
              icon="time-outline"
              variant="secondary"
              compact
              onPress={() => onAction('versions', file)}
            />
          ) : null}
          {canEdit ? (
            <>
              <Button
                label="이름 변경"
                accessibilityLabel={`${file.name} 이름 변경`}
                icon="create-outline"
                variant="secondary"
                compact
                onPress={() => onAction('rename', file)}
              />
              <Button
                label="삭제"
                accessibilityLabel={`${file.name} 삭제`}
                icon="trash-outline"
                variant="danger"
                compact
                onPress={() => onAction('remove', file)}
              />
            </>
          ) : null}
        </RowMenu>
      ) : null}
    </View>
  );
});

/** 「여러 개 고르기」 중의 파일 한 줄 — 줄 전체가 체크 상자다. */
export const PickRow = memo(function PickRow({
  file,
  divider,
  isNew,
  checked,
  onAction,
}: {
  file: FileEntry;
  divider: boolean;
  isNew: boolean;
  checked: boolean;
  onAction: (action: FileAction, file: FileEntry) => void;
}) {
  const { colors } = useTheme();
  return (
    <View>
      {divider ? <Divider /> : null}
      <Pressable
        onPress={() => onAction('toggle', file)}
        accessibilityRole="checkbox"
        aria-checked={checked}
        accessibilityLabel={`${file.name} 고르기`}
        style={({ pressed }) => ({
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.md,
          paddingVertical: spacing.md,
          paddingHorizontal: spacing.lg,
          backgroundColor: checked ? colors.accentSoft : pressed ? colors.surfaceAlt : 'transparent',
        })}
      >
        <Ionicons
          name={checked ? 'checkbox' : 'square-outline'}
          size={20}
          color={checked ? colors.accent : colors.textMuted}
        />
        <RowText name={file.name} about={`${formatBytes(file.size)} · ${formatRelativeTime(file.updatedAt)}`} />
        {isNew ? <Badge label="새로 옴" tone="accent" /> : null}
      </Pressable>
    </View>
  );
});

export function iconForMime(mimeType: string): 'image-outline' | 'musical-notes-outline' | 'videocam-outline' | 'document-text-outline' | 'archive-outline' | 'document-outline' {
  if (mimeType.startsWith('image/')) return 'image-outline';
  if (mimeType.startsWith('audio/')) return 'musical-notes-outline';
  if (mimeType.startsWith('video/')) return 'videocam-outline';
  if (mimeType.startsWith('text/') || mimeType === 'application/json') return 'document-text-outline';
  if (mimeType === 'application/zip' || mimeType === 'application/gzip') return 'archive-outline';
  return 'document-outline';
}
