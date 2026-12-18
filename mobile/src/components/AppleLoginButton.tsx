import * as AppleAuthentication from "expo-apple-authentication";
import { router } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { signInWithApple } from "@/auth/apple";
import { saveSession } from "@/storage/session";
import { radius, touchTarget } from "@/styles/theme";
import { notice } from "@/utils/confirm";

type AppleLoginButtonProps = {
  /** 로그인("signin") 또는 회원가입("signup"). Apple 공식 버튼 문구에 맞춘다. */
  mode: "signin" | "signup";
  /** 오류 문구를 화면에 보인다. 시작할 때 빈 문자열로 한 번 불러 이전 오류를 지운다. */
  onError: (message: string) => void;
  /** 다른 제출이 진행 중이면 누를 수 없게 한다. */
  disabled?: boolean;
};

/** iOS 공식 Sign in with Apple 버튼. 화면에서 appleLoginAvailable 로 감싸 쓴다. */
export function AppleLoginButton({ mode, onError, disabled }: AppleLoginButtonProps) {
  const [busy, setBusy] = useState(false);
  const inactive = Boolean(disabled || busy);

  const handlePress = async () => {
    if (inactive) return;
    setBusy(true);
    onError("");
    try {
      const result = await signInWithApple();
      if (result.type === "cancel") return;
      await saveSession(result.session);
      router.replace("/(tabs)");
      if (result.passwordCleared) {
        notice(
          "기존 비밀번호 해제",
          "보안을 위해 기존 비밀번호가 해제되었습니다. 앞으로는 Apple로 로그인하거나, 설정에서 비밀번호를 다시 만들 수 있습니다."
        );
      }
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={[styles.wrap, inactive && styles.inactive]} pointerEvents={inactive ? "none" : "auto"}>
      <AppleAuthentication.AppleAuthenticationButton
        buttonType={
          mode === "signup"
            ? AppleAuthentication.AppleAuthenticationButtonType.SIGN_UP
            : AppleAuthentication.AppleAuthenticationButtonType.SIGN_IN
        }
        buttonStyle={AppleAuthentication.AppleAuthenticationButtonStyle.BLACK}
        cornerRadius={radius.sm}
        style={styles.button}
        onPress={handlePress}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { width: "100%" },
  inactive: { opacity: 0.6 },
  button: { width: "100%", height: touchTarget },
});
