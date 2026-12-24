import { createElement, type ReactNode } from 'react';

/**
 * Host-component stand-ins for react-native so the real App tree renders under
 * react-test-renderer in Node. Each component keeps its props (testID, onPress,
 * disabled, onChangeText) on a host element named after the component.
 */
type HostProps = Record<string, unknown> & { readonly children?: unknown };

function host(name: string) {
  return function HostComponent(props: HostProps) {
    return createElement(name, props, props.children as ReactNode);
  };
}

export const View = host('View');
export const Text = host('Text');
export const TextInput = host('TextInput');
export const ScrollView = host('ScrollView');
export const Image = host('Image');
export const StatusBar = host('StatusBar');

export function Pressable(props: HostProps) {
  const { children, style, ...rest } = props;
  const resolvedStyle = typeof style === 'function' ? (style as (state: { pressed: boolean }) => unknown)({ pressed: false }) : style;
  const resolvedChildren = typeof children === 'function'
    ? (children as (state: { pressed: boolean }) => ReactNode)({ pressed: false })
    : children as ReactNode;
  return createElement('Pressable', { ...rest, style: resolvedStyle }, resolvedChildren);
}

export const StyleSheet = {
  create: <T,>(styles: T): T => styles,
  flatten: (style: unknown): unknown => style,
  hairlineWidth: 1,
};

export const Platform = {
  OS: 'ios' as const,
  select: <T,>(options: { readonly ios?: T; readonly default?: T }): T | undefined => options.ios ?? options.default,
};

export const PermissionsAndroid = {};
