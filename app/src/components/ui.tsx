import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { createContext, useContext, useId, useMemo, useState, type ComponentProps, type ComponentPropsWithRef, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useBottomCover } from '../lib/bottom-cover';
import { isConnectionProblem } from '../lib/connection-error';
import { CONTENT_MAX_WIDTH, TOUCH_MIN, fontSize, radius, spacing, useTheme } from '../theme';

type IconName = ComponentProps<typeof Ionicons>['name'];

// ---------------------------------------------------------------------------
// 화면 골격
// ---------------------------------------------------------------------------

export function Screen({
  children,
  refreshControl,
  padded = true,
}: {
  children: ReactNode;
  refreshControl?: ComponentProps<typeof ScrollView>['refreshControl'];
  padded?: boolean;
}) {
  const { colors } = useTheme();
  const cover = useBottomCover();

  return (
    <SafeAreaView edges={['bottom']} style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScrollView
        style={{ flex: 1 }}
        // 떠 있는 전송 카드 뒤에 맨 아래 버튼이 갇히지 않게 그 높이만큼 더 내려갈 수 있게 한다.
        contentContainerStyle={[styles.scrollContent, cover > 0 && { paddingBottom: cover }]}
        refreshControl={refreshControl}
        keyboardShouldPersistTaps="handled"
      >
        <View style={[styles.contentWrap, padded && { padding: spacing.lg }]}>{children}</View>
      </ScrollView>
    </SafeAreaView>
  );
}

export function Card({
  children,
  style,
  padded = true,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  padded?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <View
      style={[
        {
          backgroundColor: colors.surface,
          borderColor: colors.border,
          borderWidth: StyleSheet.hairlineWidth,
          borderRadius: radius.lg,
          overflow: 'hidden',
        },
        padded && { padding: spacing.lg },
        style,
      ]}
    >
      {children}
    </View>
  );
}

// ---------------------------------------------------------------------------
// 글자
// ---------------------------------------------------------------------------

export function Title({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  const { colors } = useTheme();
  return (
    <Text role="heading" style={[{ color: colors.text, fontSize: fontSize.xl, fontWeight: '700' }, style]}>
      {children}
    </Text>
  );
}

export function Subtitle({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  const { colors } = useTheme();
  return (
    <Text style={[{ color: colors.textMuted, fontSize: fontSize.md, lineHeight: 22 }, style]}>
      {children}
    </Text>
  );
}

export function Body({
  children,
  muted,
  numberOfLines,
  style,
  selectable,
  heading,
}: {
  children: ReactNode;
  muted?: boolean;
  numberOfLines?: number;
  style?: StyleProp<TextStyle>;
  /** 길게 눌러(웹은 끌어서) 복사할 수 있게 — 명령어·코드처럼 옮겨 적을 글. */
  selectable?: boolean;
  /** 카드 제목처럼 스크린리더가 제목으로 읽을 줄. */
  heading?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <Text
      numberOfLines={numberOfLines}
      selectable={selectable}
      role={heading ? 'heading' : undefined}
      style={[{ color: muted ? colors.textMuted : colors.text, fontSize: fontSize.md }, style]}
    >
      {children}
    </Text>
  );
}

export function Caption({
  children,
  style,
  numberOfLines,
  id,
}: {
  children: ReactNode;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
  /** 다른 요소가 설명으로 가리킬 때(aria-describedby). */
  id?: string;
}) {
  const { colors } = useTheme();
  return (
    <Text
      id={id}
      numberOfLines={numberOfLines}
      style={[{ color: colors.textFaint, fontSize: fontSize.xs }, style]}
    >
      {children}
    </Text>
  );
}

/**
 * 이름(accessibilityLabel)만으로는 모자란 지금 상태를 덧붙이는 속성 — "○○ 서버로 들어가기" 뒤에 "현재 · 연결됨" 처럼.
 * 웹은 화면에 보이는 요소를 가리키고(`ids`), 네이티브는 글을 준다(react-native-web 은 accessibilityHint 를 읽지 않는다).
 */
export function describedBy(ids: string[], hint: string): object {
  return Platform.OS === 'web' ? { 'aria-describedby': ids.join(' ') } : { accessibilityHint: hint };
}

// ---------------------------------------------------------------------------
// 버튼
// ---------------------------------------------------------------------------

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

export function Button({
  label,
  onPress,
  variant = 'primary',
  icon,
  loading,
  disabled,
  full,
  compact,
  style,
  accessibilityLabel,
  expanded,
}: {
  label: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  icon?: IconName;
  loading?: boolean;
  disabled?: boolean;
  full?: boolean;
  compact?: boolean;
  style?: StyleProp<ViewStyle>;
  /** 화면 글자보다 자세한 이름(예: 목록 행의 "a.txt 삭제"). 보이는 글자를 담아야 한다. 없으면 label. */
  accessibilityLabel?: string;
  /** 펼치기 버튼이면 지금 펼쳐졌는지. */
  expanded?: boolean;
}) {
  const { colors } = useTheme();
  const isDisabled = disabled || loading;

  const palette: Record<ButtonVariant, { bg: string; fg: string; border: string }> = {
    primary: { bg: colors.accent, fg: colors.accentText, border: colors.accent },
    secondary: { bg: colors.surfaceAlt, fg: colors.text, border: colors.border },
    ghost: { bg: 'transparent', fg: colors.textMuted, border: 'transparent' },
    danger: { bg: colors.dangerSoft, fg: colors.danger, border: colors.dangerSoft },
  };
  const tone = palette[variant];

  return (
    <Pressable
      onPress={isDisabled ? undefined : onPress}
      disabled={isDisabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: !!isDisabled, busy: !!loading }}
      aria-expanded={expanded}
      style={({ pressed }) => [
        {
          backgroundColor: tone.bg,
          borderColor: tone.border,
          borderWidth: StyleSheet.hairlineWidth,
          borderRadius: radius.md,
          paddingVertical: compact ? spacing.sm : spacing.md,
          paddingHorizontal: compact ? spacing.md : spacing.lg,
          // compact 는 글자 · 좌우 여백만 작다. 높이까지 줄이면(약 33) 행 메뉴 · 초대 행처럼 폰에서
          // 가장 자주 누르는 자리가 누르기 어려워진다. 일반 버튼은 원래 이 높이라 달라지지 않는다.
          minHeight: TOUCH_MIN,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: spacing.sm,
          opacity: isDisabled ? 0.5 : pressed ? 0.85 : 1,
          alignSelf: full ? 'stretch' : 'flex-start',
        },
        style,
      ]}
    >
      {loading ? (
        // 버튼이 바쁜 것은 버튼의 busy 로 알린다. 스피너는 웹에서 role="progressbar" 라, 숨기지 않으면 전송 카드의
        // 진행 막대와 함께 progressbar 가 둘이 된다(「멈추기」를 누른 뒤 멈추는 동안).
        <ActivityIndicator size="small" color={tone.fg} aria-hidden importantForAccessibility="no-hide-descendants" />
      ) : icon ? (
        <Ionicons name={icon} size={compact ? 15 : 17} color={tone.fg} />
      ) : null}
      <Text style={{ color: tone.fg, fontSize: compact ? fontSize.sm : fontSize.md, fontWeight: '600' }}>
        {label}
      </Text>
    </Pressable>
  );
}

/** 목록 항목 등에서 쓰는 아이콘 전용 버튼. */
export function IconButton({
  icon,
  onPress,
  label,
  tone,
  expanded,
}: {
  icon: IconName;
  onPress: () => void;
  label: string;
  tone?: 'default' | 'danger';
  /** 펼치기 버튼이면 지금 펼쳐졌는지. */
  expanded?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      // accessibilityState 는 react-native-web 이 읽지 않는다 — aria-* 는 웹·네이티브 모두 알아듣는다.
      aria-expanded={expanded}
      // 아이콘(20)은 그대로 두고 누르는 칸만 TOUCH_MIN 으로. hitSlop 은 뺐다 — 웹에서는 안 먹고,
      // 나란히 놓인 아이콘 버튼끼리 겹친다. PasswordInput 의 paddingRight 48 = 오른쪽 여백 4 + 이 너비.
      style={({ pressed }) => ({
        minWidth: TOUCH_MIN,
        minHeight: TOUCH_MIN,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: radius.sm,
        opacity: pressed ? 0.6 : 1,
      })}
    >
      <Ionicons name={icon} size={20} color={tone === 'danger' ? colors.danger : colors.textMuted} />
    </Pressable>
  );
}

/**
 * 알약 모양 선택 버튼 — 여럿 중 하나 고르기(radio)나 목록을 가르는 탭(tab). `ChipGroup` 안에 둔다.
 * 누르는 칸은 TOUCH_MIN 이고 보이는 알약은 그보다 작다(약 30) — 알약까지 44 로 키우면 버튼과 구분이 안 된다.
 * 칸이 실제 레이아웃 높이라(hitSlop 이 아니다) 줄바꿈돼도 이웃 칩과 겹치지 않는다.
 */
export function Chip({
  label,
  active,
  onPress,
  role = 'radio',
  accessibilityLabel,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
  role?: 'radio' | 'tab';
  /** 없으면 label. */
  accessibilityLabel?: string;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole={role}
      accessibilityLabel={accessibilityLabel ?? label}
      // accessibilityState 는 react-native-web 이 읽지 않는다 — aria-* 로 준다. 역할에 맞는 것 하나만.
      aria-checked={role === 'radio' ? active : undefined}
      aria-selected={role === 'tab' ? active : undefined}
      style={{ minHeight: TOUCH_MIN, justifyContent: 'center' }}
    >
      {({ pressed }) => (
        <View
          style={{
            paddingHorizontal: spacing.md,
            paddingVertical: spacing.sm - 2,
            borderRadius: radius.pill,
            backgroundColor: active ? colors.accentSoft : colors.surfaceAlt,
            opacity: pressed ? 0.75 : 1,
          }}
        >
          <Text
            style={{
              color: active ? colors.accent : colors.textMuted,
              fontSize: fontSize.sm,
              fontWeight: active ? '700' : '500',
            }}
          >
            {label}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

/** `Chip` 묶음 — 스크린리더가 한 묶음(라디오 묶음 · 탭 목록)으로 읽게 역할과 이름을 준다. 좁으면 줄바꿈된다. */
export function ChipGroup({
  children,
  role = 'radiogroup',
  accessibilityLabel,
  style,
}: {
  children: ReactNode;
  role?: 'radiogroup' | 'tablist';
  /** 묶음 이름(예: "참여 권한"). 화면에 보이는 제목은 부르는 쪽이 따로 둔다. */
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View
      role={role}
      aria-label={accessibilityLabel}
      style={[{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: spacing.xs }, style]}
    >
      {children}
    </View>
  );
}

/**
 * 설정 목록의 이동 행 — 왼쪽 이름, 오른쪽에 지금 값(있으면)과 화살표. 행 전체가 버튼이다.
 * 여러 개를 이어 둘 때는 간격 없는 View 로 묶는다(행 높이가 이미 TOUCH_MIN 이라 간격을 더하면 성기다).
 */
export function NavRow({
  label,
  value,
  onPress,
  accessibilityLabel,
}: {
  label: string;
  /** 오른쪽에 흐리게 보이는 지금 값. 길면 한 줄에서 잘린다. */
  value?: string;
  onPress: () => void;
  /** 버튼 이름(예: "서버 목록 열기"). 없으면 label. */
  accessibilityLabel?: string;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      style={({ pressed }) => ({
        minHeight: TOUCH_MIN,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: spacing.md,
        opacity: pressed ? 0.6 : 1,
      })}
    >
      {/* 이름은 본문 색으로 — 가장 흐린 색이면 누를 수 있는 줄로 보이지 않는다. */}
      <Text style={{ color: colors.text, fontSize: fontSize.md }}>{label}</Text>
      {/* 좁은 폰에서는 값 쪽이 줄어든다(이름은 줄이지 않는다). */}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs, flexShrink: 1 }}>
        {value ? (
          <Text numberOfLines={1} style={{ color: colors.textMuted, fontSize: fontSize.sm, flexShrink: 1 }}>
            {value}
          </Text>
        ) : null}
        <Ionicons name="chevron-forward" size={14} color={colors.textFaint} />
      </View>
    </Pressable>
  );
}

// ---------------------------------------------------------------------------
// 입력
// ---------------------------------------------------------------------------

/** Field 가 안의 입력칸에 건네는 이름과 도움말. */
const FieldContext = createContext<{ label: string; hint?: string; hintId: string } | null>(null);

/**
 * 입력칸과 그 이름 · 도움말. 안의 `Input` · `PasswordInput` 이 이름과 도움말을 받아 스크린리더에도 읽힌다 —
 * 위에 글자로만 적으면 칸에 들어갔을 때 무엇을 적는 칸인지 들리지 않는다. 칸이 이름을 직접 정했으면 그것이 먼저다.
 */
export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  const { colors } = useTheme();
  const hintId = useId();
  const field = useMemo(() => ({ label, hint, hintId }), [label, hint, hintId]);
  return (
    <View style={{ gap: spacing.xs }}>
      <Text style={{ color: colors.textMuted, fontSize: fontSize.sm, fontWeight: '600' }}>
        {label}
      </Text>
      <FieldContext.Provider value={field}>{children}</FieldContext.Provider>
      {hint ? <Caption id={hintId}>{hint}</Caption> : null}
    </View>
  );
}

const INPUT_FOCUS_BORDER = 2;
/** hairline 은 폰에서 0.3~0.5 라 색을 진하게 해도 거의 보이지 않는다. */
const INPUT_BORDER = 1;

export function Input(props: ComponentPropsWithRef<typeof TextInput>) {
  const { colors } = useTheme();
  const field = useContext(FieldContext);
  const [focused, setFocused] = useState(false);
  // 포커스 때 테두리가 두꺼워져도 안쪽 글자가 움직이지 않게 여백으로 상쇄한다.
  const borderWidth = focused ? INPUT_FOCUS_BORDER : INPUT_BORDER;
  const padding = spacing.md + INPUT_FOCUS_BORDER - borderWidth;

  return (
    <TextInput
      placeholderTextColor={colors.textFaint}
      {...props}
      accessibilityLabel={props.accessibilityLabel ?? field?.label}
      {...(field?.hint ? describedBy([field.hintId], props.accessibilityHint ?? field.hint) : null)}
      onFocus={(event) => {
        setFocused(true);
        props.onFocus?.(event);
      }}
      onBlur={(event) => {
        setFocused(false);
        props.onBlur?.(event);
      }}
      style={[
        {
          backgroundColor: colors.surface,
          borderColor: focused ? colors.accent : colors.inputBorder,
          borderWidth,
          borderRadius: radius.md,
          paddingHorizontal: padding,
          paddingVertical: padding,
          color: colors.text,
          fontSize: fontSize.md,
          // 웹의 기본 파란 아웃라인은 끄고, 위의 accent 테두리로 포커스를 표시한다.
          ...(Platform.OS === 'web' ? { outlineStyle: 'none' } : null),
        } as ViewStyle,
        props.style,
      ]}
    />
  );
}

/** 비밀번호 칸 — 눈 버튼으로 적은 것을 잠깐 볼 수 있다. 폰 자판으로 친 비밀번호를 확인하려고. */
export function PasswordInput(props: Omit<ComponentProps<typeof TextInput>, 'secureTextEntry'>) {
  const [shown, setShown] = useState(false);
  return (
    <View style={{ justifyContent: 'center' }}>
      <Input {...props} secureTextEntry={!shown} style={[{ paddingRight: 48 }, props.style]} />
      <View style={{ position: 'absolute', right: spacing.xs }}>
        <IconButton
          icon={shown ? 'eye-off-outline' : 'eye-outline'}
          label={shown ? '비밀번호 숨기기' : '비밀번호 보기'}
          onPress={() => setShown((prev) => !prev)}
        />
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// 상태 표시
// ---------------------------------------------------------------------------

export function Badge({
  label,
  tone = 'neutral',
  icon,
  id,
}: {
  label: string;
  /** 다른 요소가 설명으로 가리킬 때(describedBy). */
  id?: string;
  tone?: 'neutral' | 'accent' | 'success' | 'danger' | 'warning';
  icon?: IconName;
}) {
  const { colors } = useTheme();
  const tones = {
    neutral: { bg: colors.surfaceAlt, fg: colors.textMuted },
    accent: { bg: colors.accentSoft, fg: colors.accent },
    success: { bg: colors.successSoft, fg: colors.success },
    danger: { bg: colors.dangerSoft, fg: colors.danger },
    warning: { bg: colors.warningSoft, fg: colors.warning },
  };
  const picked = tones[tone];

  return (
    <View
      id={id}
      style={{
        backgroundColor: picked.bg,
        borderRadius: radius.pill,
        paddingHorizontal: spacing.sm + 2,
        paddingVertical: 3,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        alignSelf: 'flex-start',
      }}
    >
      {icon ? <Ionicons name={icon} size={12} color={picked.fg} /> : null}
      <Text style={{ color: picked.fg, fontSize: fontSize.xs, fontWeight: '600' }}>{label}</Text>
    </View>
  );
}

export function Loading({ label = '불러오는 중…' }: { label?: string }) {
  const { colors } = useTheme();
  return (
    <View style={{ paddingVertical: spacing.xxl, alignItems: 'center', gap: spacing.md }}>
      <ActivityIndicator color={colors.accent} />
      <Caption>{label}</Caption>
    </View>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: IconName;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <View style={{ alignItems: 'center', paddingVertical: spacing.xxl, gap: spacing.sm }}>
      <View
        style={{
          width: 56,
          height: 56,
          borderRadius: radius.pill,
          backgroundColor: colors.surfaceAlt,
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: spacing.xs,
        }}
      >
        <Ionicons name={icon} size={26} color={colors.textFaint} />
      </View>
      <Text style={{ color: colors.text, fontSize: fontSize.lg, fontWeight: '600' }}>{title}</Text>
      {description ? (
        <Text
          style={{
            color: colors.textMuted,
            fontSize: fontSize.sm,
            textAlign: 'center',
            maxWidth: 340,
            lineHeight: 20,
          }}
        >
          {description}
        </Text>
      ) : null}
      {action ? <View style={{ marginTop: spacing.md }}>{action}</View> : null}
    </View>
  );
}

export function ErrorNotice({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const { colors } = useTheme();
  const connection = isConnectionProblem(message);
  return (
    <View
      style={{
        backgroundColor: colors.dangerSoft,
        borderRadius: radius.md,
        padding: spacing.md,
        gap: spacing.sm,
      }}
    >
      <View style={{ flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-start' }}>
        <Ionicons name="alert-circle" size={18} color={colors.danger} style={{ marginTop: 1 }} />
        <Text role="alert" style={{ color: colors.danger, fontSize: fontSize.sm, flex: 1, lineHeight: 20 }}>
          {message}
        </Text>
      </View>
      {onRetry || connection ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
          {onRetry ? <Button label="다시 시도" variant="ghost" compact onPress={onRetry} /> : null}
          {/* 서버에 닿지 못한 오류면 무엇을 확인할지 알려 주는 화면으로. */}
          {connection ? (
            <Button
              label="연결 문제 해결"
              icon="medkit-outline"
              variant="ghost"
              compact
              onPress={() => router.push('/troubleshoot')}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/**
 * 안내 상자 — 오류가 아닌 알림(끊긴 이유, 찾은 아이디, 권유). 제목 한 줄 + 설명 + 아래에 버튼들.
 * 닫을 수 있으면 오른쪽 위에 닫기(onDismiss).
 */
export function Notice({
  tone = 'info',
  icon,
  title,
  children,
  actions,
  onDismiss,
}: {
  tone?: 'info' | 'success' | 'warning';
  icon?: IconName;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  onDismiss?: () => void;
}) {
  const { colors } = useTheme();
  const palette = {
    info: { bg: colors.accentSoft, fg: colors.accent, icon: 'information-circle' as IconName },
    success: { bg: colors.successSoft, fg: colors.success, icon: 'checkmark-circle' as IconName },
    warning: { bg: colors.warningSoft, fg: colors.warning, icon: 'alert-circle' as IconName },
  }[tone];
  return (
    <View style={{ backgroundColor: palette.bg, borderRadius: radius.md, padding: spacing.md, gap: spacing.sm }}>
      <View style={{ flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-start' }}>
        <Ionicons name={icon ?? palette.icon} size={18} color={palette.fg} style={{ marginTop: 1 }} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text role="status" style={{ color: palette.fg, fontSize: fontSize.sm, fontWeight: '600', lineHeight: 20 }}>
            {title}
          </Text>
          {typeof children === 'string' ? (
            <Text style={{ color: colors.text, fontSize: fontSize.sm, lineHeight: 20 }}>{children}</Text>
          ) : (
            children
          )}
        </View>
        {onDismiss ? <IconButton icon="close" label="안내 닫기" onPress={onDismiss} /> : null}
      </View>
      {actions ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>{actions}</View> : null}
    </View>
  );
}

/**
 * 글자만 있는 링크. 누르는 칸은 TOUCH_MIN 이고, 보이는 글자보다 커진 만큼은 위아래 간격에서 도로 뺀다 — 화면은 거의
 * 그대로인데 폰 브라우저에서도(hitSlop 이 안 먹는다) 손가락으로 누를 수 있다. 위아래 16 간격까지는 이웃 칸과 겹치지 않는다.
 */
export function TextLink({
  label,
  onPress,
  muted,
  small,
  style,
}: {
  label: string;
  onPress: () => void;
  /** 곁다리 링크 — 강조색 대신 흐린 글자. */
  muted?: boolean;
  small?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="link"
      style={({ pressed }) => [
        { minHeight: TOUCH_MIN, justifyContent: 'center', marginVertical: -spacing.sm, opacity: pressed ? 0.6 : 1 },
        style,
      ]}
    >
      <Text
        style={{
          color: muted ? colors.textMuted : colors.accent,
          fontSize: small ? fontSize.xs : fontSize.sm,
          fontWeight: muted ? undefined : '600',
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** 사용법 화면으로 가는 작은 글자 링크 — 처음 보는 낱말(서버·초대 코드…)이 나오는 화면 아래에. */
export function HelpLink({ label = '처음이세요? ListUp 사용법' }: { label?: string }) {
  return <TextLink label={label} onPress={() => router.push('/help')} style={{ alignSelf: 'flex-start' }} />;
}

/** 목록 사이 구분선. */
export function Divider() {
  const { colors } = useTheme();
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: colors.border }} />;
}

/** 목록 카드(padded={false}) 맨 아래의 '더 보기' — 구분선과 함께. */
export function LoadMoreFooter({
  onPress,
  loading,
  disabled,
}: {
  onPress: () => void;
  loading?: boolean;
  disabled?: boolean;
}) {
  return (
    <>
      <Divider />
      <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.md, paddingBottom: spacing.xs }}>
        <Button
          label="더 보기"
          icon="chevron-down"
          variant="secondary"
          compact
          full
          onPress={onPress}
          loading={loading}
          disabled={disabled}
        />
      </View>
    </>
  );
}

/** 좌우로 벌려 놓는 행. */
export function Row({
  children,
  gap = spacing.sm,
  style,
  wrap,
  id,
}: {
  children: ReactNode;
  id?: string;
  gap?: number;
  style?: StyleProp<ViewStyle>;
  wrap?: boolean;
}) {
  return (
    <View
      id={id}
      style={[
        { flexDirection: 'row', alignItems: 'center', gap, flexWrap: wrap ? 'wrap' : 'nowrap' },
        style,
      ]}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  scrollContent: {
    flexGrow: 1,
  },
  contentWrap: {
    width: '100%',
    maxWidth: CONTENT_MAX_WIDTH,
    alignSelf: 'center',
    gap: spacing.lg,
    flex: 1,
  },
});
