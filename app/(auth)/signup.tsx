import { router } from 'expo-router';
import React, { useState } from 'react';
import { Btn, Card, Chips, Field, H, Notice, Screen } from '../../components/ui/kit';
import { useAuth } from '../../hooks/useAuth';
import { errorText } from '../../lib/api';
import { Gender } from '../../types';

export default function SignUp() {
  const { signUp } = useAuth();
  const [f, setF] = useState({ full_name: '', email: '', phone_number: '', password: '' });
  const [gender, setGender] = useState<Gender | null>(null);
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const bind = (k: keyof typeof f) => ({ value: f[k], onChangeText: (v: string) => setF((x) => ({ ...x, [k]: v })) });
  const go = async () => {
    setBusy(true); setError('');
    try { await signUp({ ...f, gender: gender ?? '' }); router.replace('/'); } catch (x) { setError(errorText(x)); } finally { setBusy(false); }
  };
  return (
    <Screen title="Create account">
      <Card style={{ maxWidth: 460, width: '100%', alignSelf: 'center' }}>
        <H>Your details</H>
        <Notice text={error} />
        <Field label="Full name" autoComplete="name" {...bind('full_name')} />
        <Field label="Email" autoCapitalize="none" autoComplete="email" keyboardType="email-address" {...bind('email')} />
        <Field label="Phone number" keyboardType="phone-pad" autoComplete="tel" {...bind('phone_number')} />
        <Field label="Password (8 or more characters)" secureTextEntry autoComplete="new-password" {...bind('password')} />
        <Chips label="Gender (used for women-only rides)" value={gender} onChange={setGender} options={(['Female', 'Male', 'Other'] as const).map((v) => ({ value: v, label: v }))} />
        <Btn title="Create account" onPress={go} busy={busy} />
      </Card>
    </Screen>
  );
}
