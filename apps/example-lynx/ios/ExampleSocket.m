#import <Foundation/Foundation.h>
#import <Lynx/LynxModule.h>

@interface InferenceDelegate : NSObject <NSURLSessionTaskDelegate>
@end
@implementation InferenceDelegate
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task
    willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request
    completionHandler:(void (^)(NSURLRequest *))completion {
  completion(nil);
}
@end

@interface ExampleSocket : NSObject <LynxModule>
@property(atomic, strong) NSURLSessionWebSocketTask *socket;
@end

@implementation ExampleSocket
+ (NSString *)name { return @"ExampleSocket"; }
+ (NSDictionary *)methodLookup {
  return @{@"infer": @"infer:body:reply:", @"connect": @"connect:ready:", @"receive": @"receive:",
           @"send": @"send:", @"close": @"close", @"settings": @"settings:"};
}

- (void)infer:(NSString *)path body:(NSString *)body reply:(void (^)(NSString *))reply {
  if (![@[@"/generate", @"/transcribe"] containsObject:path]) { reply(@""); return; }
  NSURL *url = [NSURL URLWithString:[@"http://127.0.0.1:17865" stringByAppendingString:path]];
  NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:url];
  request.HTTPMethod = @"POST";
  request.HTTPBody = [body dataUsingEncoding:NSUTF8StringEncoding];
  [request setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
  NSURLSession *session = [NSURLSession sessionWithConfiguration:NSURLSessionConfiguration.ephemeralSessionConfiguration
                                                       delegate:[InferenceDelegate new] delegateQueue:nil];
  [[session dataTaskWithRequest:request completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
    NSInteger status = error ? 0 : ((NSHTTPURLResponse *)response).statusCode;
    NSString *text = data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : nil;
    reply(status ? [NSString stringWithFormat:@"%ld%@", (long)status, text ?: @""] : @"");
  }] resume];
  [session finishTasksAndInvalidate];
}

- (void)settings:(void (^)(NSString *))reply {
  NSDictionary *env = NSProcessInfo.processInfo.environment;
  NSDictionary *props = @{@"emulatorUrl": env[@"EVEN_EMULATOR_WS_URL"] ?: @"",
                          @"emulatorToken": env[@"EVEN_EMULATOR_TOKEN"] ?: @""};
  NSData *data = [NSJSONSerialization dataWithJSONObject:props options:0 error:nil];
  reply([[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]);
}

- (void)connect:(NSString *)address ready:(void (^)(NSString *))ready {
  [self close];
  NSURL *url = [NSURL URLWithString:address];
  if (!url || ![@[@"ws", @"wss"] containsObject:url.scheme.lowercaseString]) {
    ready(@"");
    return;
  }
  NSURLSessionWebSocketTask *task = [NSURLSession.sharedSession webSocketTaskWithURL:url];
  self.socket = task;
  [task resume];
  [task sendPingWithPongReceiveHandler:^(NSError *error) {
    ready(error ? @"" : @"open");
  }];
}

- (void)receive:(void (^)(NSString *))reply {
  NSURLSessionWebSocketTask *task = self.socket;
  if (!task) { reply(@""); return; }
  [task receiveMessageWithCompletionHandler:^(NSURLSessionWebSocketMessage *message, NSError *error) {
    reply(error ? @"" : (message.string ?: @""));
  }];
}

- (void)send:(NSString *)text {
  NSURLSessionWebSocketTask *task = self.socket;
  NSURLSessionWebSocketMessage *message = [[NSURLSessionWebSocketMessage alloc] initWithString:text];
  [task sendMessage:message completionHandler:^(NSError *error) {
    if (error) [task cancel];
  }];
}

- (void)close {
  [self.socket cancel];
  self.socket = nil;
}
- (void)dealloc { [_socket cancel]; }
@end
