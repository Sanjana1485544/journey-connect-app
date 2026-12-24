// Phones: Google or Apple Maps. Browsers get RouteMap.web.tsx instead.
import React, { useMemo } from 'react';
import { View } from 'react-native';
import MapView, { Marker, Polyline } from 'react-native-maps';
import { LatLon } from '../types';
import { MARKER, MapProps } from './map-types';

const ll = (p: LatLon) => ({ latitude: p.lat, longitude: p.lon });
export default function RouteMap({ route = [], highlight = [], markers = [], onPick, height = 320 }: MapProps) {
  const region = useMemo(() => {
    if (route.length < 2) return { latitude: 17.9, longitude: 79.1, latitudeDelta: 3, longitudeDelta: 3 };
    const la = route.map((p) => p.lat), lo = route.map((p) => p.lon);
    return { latitude: (Math.min(...la) + Math.max(...la)) / 2, longitude: (Math.min(...lo) + Math.max(...lo)) / 2, latitudeDelta: (Math.max(...la) - Math.min(...la)) * 1.4 + 0.1, longitudeDelta: (Math.max(...lo) - Math.min(...lo)) * 1.4 + 0.1 };
  }, [route]);
  return (
    <View style={{ height, borderRadius: 10, overflow: 'hidden' }}>
      <MapView style={{ flex: 1 }} initialRegion={region} onPress={(e) => onPick?.({ lat: e.nativeEvent.coordinate.latitude, lon: e.nativeEvent.coordinate.longitude })}>
        {route.length > 1 && <Polyline coordinates={route.map(ll)} strokeColor={MARKER.start} strokeWidth={4} />}
        {highlight.length > 1 && <Polyline coordinates={highlight.map(ll)} strokeColor={MARKER.pickup} strokeWidth={6} />}
        {markers.map((m) => <Marker key={m.id} coordinate={ll(m)} title={m.label} pinColor={MARKER[m.kind]} />)}
      </MapView>
    </View>
  );
}
