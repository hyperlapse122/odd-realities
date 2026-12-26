#import "OddBle.h"
#import <CoreBluetooth/CoreBluetooth.h>

typedef void (^OddBleCallback)(NSString *);

@interface OddBle () <CBCentralManagerDelegate, CBPeripheralDelegate>
@property(nonatomic, strong) CBCentralManager *central;
@property(nonatomic, strong) NSMutableDictionary<NSString *, CBPeripheral *> *devices;
@property(nonatomic, strong) NSMutableDictionary<NSString *, NSNumber *> *rssis;
@property(nonatomic, strong) NSMutableDictionary<NSString *, OddBleCallback> *pending;
@property(nonatomic, strong) NSMutableDictionary<NSString *, NSString *> *transactions;
@property(nonatomic, strong) NSMutableDictionary<NSString *, NSMutableSet<NSString *> *> *discovering;
@property(nonatomic, strong) NSMutableArray<NSDictionary *> *events;
@property(nonatomic, strong) NSMutableSet<NSString *> *monitors;
@property(nonatomic, strong) NSMutableDictionary<NSString *, NSMutableArray<void (^)(void)> *> *gattQueues;
@property(nonatomic, strong) dispatch_queue_t queue;
@property(nonatomic) BOOL destroyed;
@end

@implementation OddBle

+ (NSString *)name { return @"OddBle"; }

+ (NSDictionary<NSString *, NSString *> *)methodLookup {
  return @{ @"call": NSStringFromSelector(@selector(call:argsJson:callback:)) };
}

- (instancetype)init {
  if ((self = [super init])) {
    _devices = [NSMutableDictionary dictionary];
    _rssis = [NSMutableDictionary dictionary];
    _pending = [NSMutableDictionary dictionary];
    _transactions = [NSMutableDictionary dictionary];
    _discovering = [NSMutableDictionary dictionary];
    _events = [NSMutableArray array];
    _monitors = [NSMutableSet set];
    _gattQueues = [NSMutableDictionary dictionary];
    _queue = dispatch_queue_create("org.oddrealities.lynx.bluetooth", DISPATCH_QUEUE_SERIAL);
    _central = [[CBCentralManager alloc] initWithDelegate:self queue:_queue options:nil];
  }
  return self;
}

- (void)dealloc {
  [_central stopScan];
  for (CBPeripheral *p in _devices.allValues) {
    if (p.state != CBPeripheralStateDisconnected) [_central cancelPeripheralConnection:p];
  }
}

- (void)reply:(OddBleCallback)callback value:(id)value error:(NSString *)error {
  NSDictionary *result = error ? @{@"error": error} : @{@"value": value ?: [NSNull null]};
  NSData *data = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
  callback([[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]);
}

- (NSString *)state {
  switch (self.central.state) {
    case CBManagerStateResetting: return @"Resetting";
    case CBManagerStateUnsupported: return @"Unsupported";
    case CBManagerStateUnauthorized: return @"Unauthorized";
    case CBManagerStatePoweredOff: return @"PoweredOff";
    case CBManagerStatePoweredOn: return @"PoweredOn";
    default: return @"Unknown";
  }
}

- (NSDictionary *)device:(CBPeripheral *)peripheral {
  NSString *deviceId = peripheral.identifier.UUIDString;
  return @{@"id": deviceId, @"name": peripheral.name ?: [NSNull null],
           @"localName": peripheral.name ?: [NSNull null],
           @"rssi": self.rssis[deviceId] ?: [NSNull null],
           @"mtu": @([peripheral maximumWriteValueLengthForType:CBCharacteristicWriteWithoutResponse] + 3)};
}

- (NSString *)key:(NSString *)kind peripheral:(CBPeripheral *)p characteristic:(CBCharacteristic *)c {
  return [NSString stringWithFormat:@"%@|%@|%@|%@", kind, p.identifier.UUIDString,
          c.service.UUID.UUIDString ?: @"", c.UUID.UUIDString ?: @""];
}

- (NSDictionary *)characteristic:(CBCharacteristic *)c {
  return @{@"uuid": c.UUID.UUIDString,
           @"serviceUUID": c.service.UUID.UUIDString,
           @"value": c.value ? [c.value base64EncodedStringWithOptions:0] : [NSNull null],
           @"isWritableWithResponse": @((c.properties & CBCharacteristicPropertyWrite) != 0),
           @"isWritableWithoutResponse": @((c.properties & CBCharacteristicPropertyWriteWithoutResponse) != 0),
           @"isNotifiable": @((c.properties & (CBCharacteristicPropertyNotify | CBCharacteristicPropertyIndicate)) != 0)};
}

- (BOOL)save:(NSString *)key callback:(OddBleCallback)callback {
  if (self.pending[key]) {
    [self reply:callback value:nil error:@"Operation already in progress"];
    return NO;
  }
  self.pending[key] = [callback copy];
  return YES;
}

- (void)finish:(NSString *)key value:(id)value error:(NSError *)error {
  OddBleCallback callback = self.pending[key];
  if (!callback) return;
  [self.pending removeObjectForKey:key];
  for (NSString *transaction in [self.transactions.allKeys copy]) {
    if ([self.transactions[transaction] isEqualToString:key]) [self.transactions removeObjectForKey:transaction];
  }
  [self reply:callback value:value error:error.localizedDescription];
}

- (CBPeripheral *)peripheral:(id)identifier {
  if (![identifier isKindOfClass:NSString.class]) return nil;
  CBPeripheral *p = self.devices[identifier];
  if (!p) {
    NSUUID *uuid = [[NSUUID alloc] initWithUUIDString:identifier];
    if (uuid) p = [self.central retrievePeripheralsWithIdentifiers:@[uuid]].firstObject;
    if (p) self.devices[p.identifier.UUIDString] = p;
  }
  return p;
}

- (CBCharacteristic *)find:(CBPeripheral *)p service:(id)serviceId characteristic:(id)characteristicId {
  if (![serviceId isKindOfClass:NSString.class] || ![characteristicId isKindOfClass:NSString.class]) return nil;
  CBUUID *serviceUUID = [CBUUID UUIDWithString:serviceId];
  CBUUID *charUUID = [CBUUID UUIDWithString:characteristicId];
  for (CBService *service in p.services) {
    if (![service.UUID isEqual:serviceUUID]) continue;
    for (CBCharacteristic *characteristic in service.characteristics) {
      if ([characteristic.UUID isEqual:charUUID]) return characteristic;
    }
  }
  return nil;
}

- (void)call:(NSString *)method argsJson:(NSString *)json callback:(OddBleCallback)callback {
  dispatch_async(self.queue, ^{
    NSError *parseError = nil;
    id args = [NSJSONSerialization JSONObjectWithData:[json dataUsingEncoding:NSUTF8StringEncoding] options:NSJSONReadingFragmentsAllowed error:&parseError];
    if (![args isKindOfClass:NSArray.class]) {
      [self reply:callback value:nil error:@"Invalid argument array"];
      return;
    }
    NSSet *serialized = [NSSet setWithArray:@[@"discoverAllServicesAndCharacteristicsForDevice", @"readCharacteristicForDevice", @"writeCharacteristicWithResponseForDevice", @"writeCharacteristicWithoutResponseForDevice", @"monitorCharacteristicForDevice", @"unmonitor"]];
    NSString *device = [args count] && [args[0] isKindOfClass:NSString.class] ? args[0] : nil;
    if (![serialized containsObject:method] || !device) {
      [self invoke:method args:args callback:callback];
      return;
    }
    NSMutableArray *queue = self.gattQueues[device];
    if (!queue) {
      queue = [NSMutableArray array];
      self.gattQueues[device] = queue;
    }
    __weak OddBle *weakSelf = self;
    [queue addObject:[^{
      OddBle *strongSelf = weakSelf;
      if (!strongSelf) return;
      [strongSelf invoke:method args:args callback:^(NSString *result) {
        callback(result);
        NSMutableArray *current = strongSelf.gattQueues[device];
        if (current.count) [current removeObjectAtIndex:0];
        if (current.count) {
          void (^next)(void) = current.firstObject;
          next();
        } else {
          [strongSelf.gattQueues removeObjectForKey:device];
        }
      }];
    } copy]];
    if (queue.count == 1) {
      void (^first)(void) = queue.firstObject;
      first();
    }
  });
}

- (void)invoke:(NSString *)method args:(NSArray *)args callback:(OddBleCallback)callback {
  if ([method isEqualToString:@"info"]) self.destroyed = NO;
  if (self.destroyed) {
    [self reply:callback value:nil error:@"Bluetooth manager destroyed"];
    return;
  }
  if ([method isEqualToString:@"info"]) {
    [self reply:callback value:@{@"os": @"ios", @"androidApiLevel": [NSNull null]} error:nil];
  } else if ([method isEqualToString:@"state"]) {
    [self reply:callback value:self.state error:nil];
  } else if ([method isEqualToString:@"requestPermissions"]) {
    if (@available(iOS 13.1, *)) {
      CBManagerAuthorization a = CBManager.authorization;
      [self reply:callback value:@(a == CBManagerAuthorizationAllowedAlways || a == CBManagerAuthorizationNotDetermined) error:nil];
    } else {
      [self reply:callback value:@YES error:nil];
    }
  } else if ([method isEqualToString:@"poll"]) {
    NSArray *events = [self.events copy];
    [self.events removeAllObjects];
    [self reply:callback value:events error:nil];
  } else if ([method isEqualToString:@"cancelTransaction"]) {
    NSString *transaction = args.count && [args[0] isKindOfClass:NSString.class] ? args[0] : nil;
    NSString *key = transaction ? self.transactions[transaction] : nil;
    if (key) {
      NSArray *parts = [key componentsSeparatedByString:@"|"];
      CBPeripheral *p = parts.count > 1 ? [self peripheral:parts[1]] : nil;
      if (p) [self.central cancelPeripheralConnection:p];
    }
    [self reply:callback value:nil error:nil];
  } else if ([method isEqualToString:@"startDeviceScan"]) {
    if (self.central.state != CBManagerStatePoweredOn) {
      [self reply:callback value:nil error:[@"Bluetooth state: " stringByAppendingString:self.state]];
      return;
    }
    NSArray *ids = args.count && [args[0] isKindOfClass:NSArray.class] ? args[0] : nil;
    NSMutableArray *uuids = [NSMutableArray array];
    for (id uuid in ids) if ([uuid isKindOfClass:NSString.class]) [uuids addObject:[CBUUID UUIDWithString:uuid]];
    NSDictionary *options = args.count > 1 && [args[1] isKindOfClass:NSDictionary.class] ? args[1] : @{};
    [self.central scanForPeripheralsWithServices:uuids.count ? uuids : nil
                                        options:@{CBCentralManagerScanOptionAllowDuplicatesKey: options[@"allowDuplicates"] ?: @NO}];
    [self reply:callback value:nil error:nil];
  } else if ([method isEqualToString:@"stopDeviceScan"]) {
    [self.central stopScan];
    [self reply:callback value:nil error:nil];
  } else if ([method isEqualToString:@"destroy"]) {
    self.destroyed = YES;
    [self.central stopScan];
    for (CBPeripheral *p in self.devices.allValues) [self.central cancelPeripheralConnection:p];
    NSArray *callbacks = self.pending.allValues;
    [self.pending removeAllObjects];
    [self.transactions removeAllObjects];
    for (OddBleCallback pending in callbacks) [self reply:pending value:nil error:@"Bluetooth manager destroyed"];
    [self.monitors removeAllObjects];
    [self.events removeAllObjects];
    [self reply:callback value:nil error:nil];
  } else {
    CBPeripheral *p = args.count ? [self peripheral:args[0]] : nil;
    if (!p) {
      [self reply:callback value:nil error:@"Unknown peripheral"];
      return;
    }
    p.delegate = self;
    if (![method isEqualToString:@"connectToDevice"] && ![method isEqualToString:@"cancelDeviceConnection"] && p.state != CBPeripheralStateConnected) {
      [self reply:callback value:nil error:@"Peripheral is not connected"];
      return;
    }
    NSString *key = [self key:method peripheral:p characteristic:nil];
    if ([method isEqualToString:@"connectToDevice"]) {
      if (p.state == CBPeripheralStateConnected) [self reply:callback value:[self device:p] error:nil];
      else if ([self save:key callback:callback]) [self.central connectPeripheral:p options:nil];
    } else if ([method isEqualToString:@"cancelDeviceConnection"]) {
      if (p.state == CBPeripheralStateDisconnected) [self reply:callback value:[self device:p] error:nil];
      else if ([self save:key callback:callback]) [self.central cancelPeripheralConnection:p];
    } else if ([method isEqualToString:@"discoverAllServicesAndCharacteristicsForDevice"]) {
      if (p.state != CBPeripheralStateConnected) [self reply:callback value:nil error:@"Peripheral is not connected"];
      else if ([self save:key callback:callback]) [p discoverServices:nil];
    } else if ([method isEqualToString:@"servicesForDevice"]) {
      NSMutableArray *services = [NSMutableArray array];
      for (CBService *s in p.services) [services addObject:@{@"uuid": s.UUID.UUIDString}];
      [self reply:callback value:services error:nil];
    } else if ([method isEqualToString:@"characteristicsForDevice"]) {
      NSMutableArray *chars = [NSMutableArray array];
      if (args.count > 1 && [args[1] isKindOfClass:NSString.class]) {
        CBUUID *uuid = [CBUUID UUIDWithString:args[1]];
        for (CBService *s in p.services)
          if ([s.UUID isEqual:uuid]) for (CBCharacteristic *c in s.characteristics) [chars addObject:[self characteristic:c]];
      }
      [self reply:callback value:chars error:nil];
    } else if ([method isEqualToString:@"requestMTUForDevice"]) {
      [self reply:callback value:[self device:p] error:nil];
    } else if (args.count < 3) {
      [self reply:callback value:nil error:@"Missing service or characteristic UUID"];
    } else {
      CBCharacteristic *c = [self find:p service:args[1] characteristic:args[2]];
      if (!c) {
        [self reply:callback value:nil error:@"Characteristic not found"];
        return;
      }
      if ([method isEqualToString:@"readCharacteristicForDevice"]) {
        if (c.isNotifying || [self.monitors containsObject:[self key:@"monitor" peripheral:p characteristic:c]]) {
          [self reply:callback value:nil error:@"Read and notify share a CoreBluetooth callback. Use the active subscription."];
          return;
        }
        key = [self key:@"read" peripheral:p characteristic:c];
        if ([self save:key callback:callback]) {
          if (args.count > 3 && [args[3] isKindOfClass:NSString.class]) self.transactions[args[3]] = key;
          [p readValueForCharacteristic:c];
        }
      } else if ([method isEqualToString:@"writeCharacteristicWithResponseForDevice"] || [method isEqualToString:@"writeCharacteristicWithoutResponseForDevice"]) {
        NSData *data = args.count > 3 && [args[3] isKindOfClass:NSString.class] ? [[NSData alloc] initWithBase64EncodedString:args[3] options:0] : nil;
        if (!data) {
          [self reply:callback value:nil error:@"Invalid base64 data"];
          return;
        }
        BOOL withResponse = [method isEqualToString:@"writeCharacteristicWithResponseForDevice"];
        if (withResponse) {
          key = [self key:@"write" peripheral:p characteristic:c];
          if ([self save:key callback:callback]) {
            if (args.count > 4 && [args[4] isKindOfClass:NSString.class]) self.transactions[args[4]] = key;
            [p writeValue:data forCharacteristic:c type:CBCharacteristicWriteWithResponse];
          }
        } else {
          if (@available(iOS 11.0, *)) {
            if (!p.canSendWriteWithoutResponse) {
              [self reply:callback value:nil error:@"Peripheral write queue is full"];
              return;
            }
          }
          [p writeValue:data forCharacteristic:c type:CBCharacteristicWriteWithoutResponse];
          [self reply:callback value:[self characteristic:c] error:nil];
        }
      } else if ([method isEqualToString:@"monitorCharacteristicForDevice"]) {
        [self.monitors addObject:[self key:@"monitor" peripheral:p characteristic:c]];
        if (c.isNotifying) {
          [self reply:callback value:nil error:nil];
          return;
        }
        key = [self key:@"notify" peripheral:p characteristic:c];
        if ([self save:key callback:callback]) [p setNotifyValue:YES forCharacteristic:c];
      } else if ([method isEqualToString:@"unmonitor"]) {
        [self.monitors removeObject:[self key:@"monitor" peripheral:p characteristic:c]];
        if (!c.isNotifying) {
          [self reply:callback value:nil error:nil];
          return;
        }
        key = [self key:@"notify" peripheral:p characteristic:c];
        if ([self save:key callback:callback]) [p setNotifyValue:NO forCharacteristic:c];
      } else {
        [self reply:callback value:nil error:@"Unknown method"];
      }
    }
  }
}

- (void)centralManagerDidUpdateState:(CBCentralManager *)central {
  [self.events addObject:@{@"type": @"state", @"value": self.state}];
  if (central.state != CBManagerStatePoweredOn) {
    NSArray *keys = [self.pending.allKeys copy];
    NSError *error = [NSError errorWithDomain:@"OddBle" code:1 userInfo:@{NSLocalizedDescriptionKey: [@"Bluetooth state: " stringByAppendingString:self.state]}];
    for (NSString *key in keys) [self finish:key value:nil error:error];
  }
}

- (void)centralManager:(CBCentralManager *)central didDiscoverPeripheral:(CBPeripheral *)p advertisementData:(NSDictionary<NSString *,id> *)ad RSSI:(NSNumber *)rssi {
  self.devices[p.identifier.UUIDString] = p;
  self.rssis[p.identifier.UUIDString] = rssi;
  NSMutableDictionary *device = [[self device:p] mutableCopy];
  if ([ad[CBAdvertisementDataLocalNameKey] isKindOfClass:NSString.class]) device[@"localName"] = ad[CBAdvertisementDataLocalNameKey];
  [self.events addObject:@{@"type": @"scan", @"value": device}];
}

- (void)centralManager:(CBCentralManager *)central didConnectPeripheral:(CBPeripheral *)p {
  p.delegate = self;
  [self finish:[self key:@"connectToDevice" peripheral:p characteristic:nil] value:[self device:p] error:nil];
}

- (void)centralManager:(CBCentralManager *)central didFailToConnectPeripheral:(CBPeripheral *)p error:(NSError *)error {
  [self finish:[self key:@"connectToDevice" peripheral:p characteristic:nil] value:nil error:error ?: [NSError errorWithDomain:@"OddBle" code:2 userInfo:@{NSLocalizedDescriptionKey: @"Connection failed"}]];
}

- (void)centralManager:(CBCentralManager *)central didDisconnectPeripheral:(CBPeripheral *)p error:(NSError *)error {
  NSString *id = p.identifier.UUIDString;
  NSString *prefix = [NSString stringWithFormat:@"|%@|", id];
  NSError *failure = error ?: [NSError errorWithDomain:@"OddBle" code:3 userInfo:@{NSLocalizedDescriptionKey: @"Peripheral disconnected"}];
  [self finish:[self key:@"cancelDeviceConnection" peripheral:p characteristic:nil] value:[self device:p] error:nil];
  for (NSString *key in [self.pending.allKeys copy]) if ([key containsString:prefix]) [self finish:key value:nil error:failure];
  for (NSString *key in [self.monitors copy]) if ([key containsString:prefix]) [self.monitors removeObject:key];
  [self.discovering removeObjectForKey:id];
  NSMutableDictionary *event = [@{@"type": @"disconnect", @"id": id, @"value": [self device:p]} mutableCopy];
  if (error) event[@"error"] = error.localizedDescription;
  [self.events addObject:event];
}

- (void)peripheral:(CBPeripheral *)p didDiscoverServices:(NSError *)error {
  NSString *key = [self key:@"discoverAllServicesAndCharacteristicsForDevice" peripheral:p characteristic:nil];
  if (error || !p.services.count) {
    [self finish:key value:[self device:p] error:error];
    return;
  }
  NSMutableSet *waiting = [NSMutableSet set];
  for (CBService *service in p.services) {
    [waiting addObject:service.UUID.UUIDString];
    [p discoverCharacteristics:nil forService:service];
  }
  self.discovering[p.identifier.UUIDString] = waiting;
}

- (void)peripheral:(CBPeripheral *)p didDiscoverCharacteristicsForService:(CBService *)service error:(NSError *)error {
  NSString *key = [self key:@"discoverAllServicesAndCharacteristicsForDevice" peripheral:p characteristic:nil];
  NSMutableSet *waiting = self.discovering[p.identifier.UUIDString];
  if (!waiting) return;
  if (error) {
    [self.discovering removeObjectForKey:p.identifier.UUIDString];
    [self finish:key value:nil error:error];
    return;
  }
  [waiting removeObject:service.UUID.UUIDString];
  if (!waiting.count) {
    [self.discovering removeObjectForKey:p.identifier.UUIDString];
    [self finish:key value:[self device:p] error:nil];
  }
}

- (void)peripheral:(CBPeripheral *)p didUpdateValueForCharacteristic:(CBCharacteristic *)c error:(NSError *)error {
  NSString *readKey = [self key:@"read" peripheral:p characteristic:c];
  if (self.pending[readKey]) {
    [self finish:readKey value:[self characteristic:c] error:error];
  } else if ([self.monitors containsObject:[self key:@"monitor" peripheral:p characteristic:c]]) {
    NSMutableDictionary *event = [@{@"type": @"notification", @"id": p.identifier.UUIDString,
                                     @"serviceUUID": c.service.UUID.UUIDString,
                                     @"characteristicUUID": c.UUID.UUIDString,
                                     @"value": [self characteristic:c]} mutableCopy];
    if (error) event[@"error"] = error.localizedDescription;
    [self.events addObject:event];
  }
}

- (void)peripheral:(CBPeripheral *)p didWriteValueForCharacteristic:(CBCharacteristic *)c error:(NSError *)error {
  [self finish:[self key:@"write" peripheral:p characteristic:c] value:[self characteristic:c] error:error];
}

- (void)peripheral:(CBPeripheral *)p didUpdateNotificationStateForCharacteristic:(CBCharacteristic *)c error:(NSError *)error {
  [self finish:[self key:@"notify" peripheral:p characteristic:c] value:nil error:error];
  if (!error) return;
  [self.monitors removeObject:[self key:@"monitor" peripheral:p characteristic:c]];
  [self.events addObject:@{@"type": @"notification", @"id": p.identifier.UUIDString,
                           @"serviceUUID": c.service.UUID.UUIDString,
                           @"characteristicUUID": c.UUID.UUIDString,
                           @"value": [self characteristic:c],
                           @"error": error.localizedDescription}];
}

@end
