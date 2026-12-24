import { Link, router } from 'expo-router';
import React, { useState } from 'react';
import { Text } from 'react-native';
import { Btn, C, Card, Field, H, Notice, Row, Screen, T } from '../../components/ui/kit';
import { useAuth } from '../../hooks/useAuth';
import { errorText } from '../../lib/api';

export default function Login() {
  const { signIn } = useAuth();
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const go = async (e = email, p = password) => {
    setBusy(true); setError('');
    try { await signIn(e.trim(), p); router.replace('/'); } catch (x) { setError(errorText(x)); } finally { setBusy(false); }
  };
  return (
    <Screen title="Journey Connect" back={false}>
      <Card style={{ maxWidth: 460, width: '100%', alignSelf: 'center' }}>
        <H>Sign in</H>
        <Notice text={error} />
        <Field label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address" />
        <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" onSubmitEditing={() => go()} />
        <Btn title="Sign in" onPress={() => go()} busy={busy} disabled={!email || !password} />
        <Row><T soft>New here?</T><Link href="/(auth)/signup"><Text style={{ color: C.board, fontWeight: '700', fontSize: 15 }}>Create an account</Text></Link></Row>
      </Card>
      <Card style={{ maxWidth: 460, width: '100%', alignSelf: 'center' }}>
        <H>Try a demo account</H>
        <T soft>Available when the server runs in lab mode.</T>
        <Row><Btn kind="plain" title="Demo rider" disabled={busy} onPress={() => go('rider@demo.test', 'demo-rider')} /><Btn kind="plain" title="Demo driver" disabled={busy} onPress={() => go('driver@demo.test', 'demo-driver')} /></Row>
      </Card>
    </Screen>
  );
}
