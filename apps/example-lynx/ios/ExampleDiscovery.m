#import <Foundation/Foundation.h>
#import <Lynx/LynxModule.h>
#import <netdb.h>
#import <netinet/in.h>

@interface ExampleDiscovery : NSObject <LynxModule, NSNetServiceBrowserDelegate, NSNetServiceDelegate>
@property(nonatomic, strong) NSNetServiceBrowser *browser;
@property(nonatomic, strong) NSMutableDictionary<NSString *, NSNetService *> *services;
@property(nonatomic, strong) NSMutableSet<NSString *> *found;
@property(nonatomic, strong) NSMutableArray<NSDictionary *> *events;
@end

@implementation ExampleDiscovery
+ (NSString *)name { return @"ExampleDiscovery"; }
+ (NSDictionary *)methodLookup { return @{@"call": @"call:args:callback:"}; }
- (instancetype)init {
  if ((self = [super init])) {
    _services = [NSMutableDictionary dictionary];
    _found = [NSMutableSet set];
    _events = [NSMutableArray array];
  }
  return self;
}
- (void)emit:(NSString *)name value:(NSDictionary *)value {
  if (self.events.count >= 256) [self.events removeObjectAtIndex:0];
  [self.events addObject:@{@"name": name, @"value": value}];
}
- (void)stop {
  self.browser.delegate = nil;
  [self.browser stop];
  self.browser = nil;
  for (NSNetService *service in self.services.allValues) { service.delegate = nil; [service stop]; }
  [self.services removeAllObjects];
  [self.found removeAllObjects];
  [self.events removeAllObjects];
}
- (void)call:(NSString *)method args:(NSString *)args callback:(void (^)(NSString *))callback {
  dispatch_async(dispatch_get_main_queue(), ^{
    NSDictionary *result;
    if ([method isEqualToString:@"start"]) {
      [self stop];
      NSData *data = [args dataUsingEncoding:NSUTF8StringEncoding];
      NSArray *values = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
      if (![values isKindOfClass:NSArray.class] || !values.count || ![values[0] isKindOfClass:NSString.class]) {
        result = @{@"error": @"Invalid service type"};
      } else {
        self.browser = [NSNetServiceBrowser new];
        self.browser.delegate = self;
        [self.browser searchForServicesOfType:values[0] inDomain:@"local."];
        result = @{@"value": NSNull.null};
      }
    } else if ([method isEqualToString:@"stop"]) {
      [self stop]; result = @{@"value": NSNull.null};
    } else if ([method isEqualToString:@"poll"]) {
      result = @{@"value": [self.events copy]}; [self.events removeAllObjects];
    } else result = @{@"error": @"Unknown discovery method"};
    NSData *data = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
    callback([[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]);
  });
}
- (void)netServiceBrowserWillSearch:(NSNetServiceBrowser *)browser {
  if (browser == self.browser) [self emit:@"onReady" value:@{}];
}
- (void)netServiceBrowser:(NSNetServiceBrowser *)browser didNotSearch:(NSDictionary *)error {
  if (browser == self.browser) [self emit:@"onError" value:@{@"message": [NSString stringWithFormat:@"Discovery failed: %@", error]}];
}
- (void)netServiceBrowser:(NSNetServiceBrowser *)browser didFindService:(NSNetService *)service moreComing:(BOOL)more {
  if (browser != self.browser) return;
  NSNetService *old = self.services[service.name];
  old.delegate = nil; [old stop];
  self.services[service.name] = service;
  service.delegate = self;
  [service resolveWithTimeout:10];
}
- (void)netServiceBrowser:(NSNetServiceBrowser *)browser didRemoveService:(NSNetService *)service moreComing:(BOOL)more {
  if (browser != self.browser) return;
  NSNetService *current = self.services[service.name];
  current.delegate = nil; [current stop];
  [self.services removeObjectForKey:service.name];
  if ([self.found containsObject:service.name]) {
    [self.found removeObject:service.name];
    [self emit:@"onLost" value:@{@"id": service.name}];
  }
}
- (void)netServiceDidResolveAddress:(NSNetService *)service {
  if (self.services[service.name] != service) return;
  NSString *host = nil;
  for (NSData *data in service.addresses) {
    if (data.length < sizeof(struct sockaddr)) continue;
    const struct sockaddr *addr = data.bytes;
    char buffer[NI_MAXHOST];
    if (getnameinfo(addr, (socklen_t)data.length, buffer, sizeof(buffer), NULL, 0, NI_NUMERICHOST) != 0) continue;
    NSString *candidate = [NSString stringWithUTF8String:buffer];
    if (!host || addr->sa_family == AF_INET) host = candidate;
    if (addr->sa_family == AF_INET) break;
  }
  if (!host || service.port < 1 || service.port > 65535) return;
  NSMutableDictionary *txt = [NSMutableDictionary dictionary];
  NSDictionary<NSString *, NSData *> *entries = [NSNetService dictionaryFromTXTRecordData:service.TXTRecordData ?: [NSData data]];
  for (NSString *key in entries) {
    NSString *value = [[NSString alloc] initWithData:entries[key] encoding:NSUTF8StringEncoding];
    if (value) txt[key] = value;
  }
  [self.found addObject:service.name];
  [self emit:@"onFound" value:@{@"id": service.name, @"host": host, @"port": @(service.port), @"txt": txt}];
}
- (void)netService:(NSNetService *)service didNotResolve:(NSDictionary *)error {
  if (self.services[service.name] == service) [self emit:@"onError" value:@{@"message": [NSString stringWithFormat:@"Could not resolve %@: %@", service.name, error]}];
}
- (void)destroy { dispatch_async(dispatch_get_main_queue(), ^{ [self stop]; }); }
@end
