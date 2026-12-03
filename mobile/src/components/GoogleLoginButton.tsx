import { router } from "expo-router";
import { useState } from "react";
import { signInWithGoogle } from "@/auth/google";
import { Button } from "@/components/Button";
import { saveSession } from "@/storage/session";

type GoogleLoginButtonProps = {
  label: string;
  /** 오류 문구를 화면에 보인다. 시작할 때 빈 문자열로 한 번 불러 이전 오류를 지운다. */
  onError: (message: string) => void;
  /** 다른 제출(이메일 로그인 등)이 진행 중이면 누를 수 없게 한다. */
  disabled?: boolean;
};

/** Android 전용 Google 로그인 버튼. 화면에서 googleLoginAvailable 로 감싸 쓴다. 브라우저를 닫아 취소하면 아무것도 띄우지 않는다. */
export function GoogleLoginButton({ label, onError, disabled }: GoogleLoginButtonProps) {
  const [busy, setBusy] = useState(false);

  const handlePress = async () => {
    setBusy(true);
    onError("");
    try {
      const result = await signInWithGoogle();
      if (result.type === "cancel") return;
      await saveSession(result.session);
      router.replace("/(tabs)");
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button
      label={label}
      variant="secondary"
      busy={busy}
      busyLabel="Google 로그인 중"
      disabled={disabled}
      accessibilityHint="브라우저에서 Google 계정을 고릅니다"
      onPress={handlePress}
    />
  );
}
