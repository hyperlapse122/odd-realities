#import <CommonCrypto/CommonDigest.h>
#import <Foundation/Foundation.h>
#import <Lynx/LynxModule.h>

@interface OddDownload : NSObject <NSURLSessionDataDelegate, NSURLSessionTaskDelegate>
@property(nonatomic) NSUInteger limit;
@property(nonatomic, strong) NSMutableData *bytes;
@property(nonatomic, strong) NSError *failure;
@property(nonatomic, strong) dispatch_semaphore_t done;
@end
@implementation OddDownload
- (instancetype)init {
  if ((self = [super init])) {
    _bytes = [NSMutableData data];
    _done = dispatch_semaphore_create(0);
  }
  return self;
}
- (void)URLSession:(NSURLSession *)session
              dataTask:(NSURLSessionDataTask *)task
    didReceiveResponse:(NSURLResponse *)response
     completionHandler:(void (^)(NSURLSessionResponseDisposition))completion {
  NSHTTPURLResponse *http = (NSHTTPURLResponse *)response;
  if (![response isKindOfClass:NSHTTPURLResponse.class] || http.statusCode != 200 ||
      response.expectedContentLength > (long long)self.limit) {
    self.failure =
        [NSError errorWithDomain:@"ExampleFiles"
                            code:1
                        userInfo:@{NSLocalizedDescriptionKey : @"Firmware response rejected"}];
    completion(NSURLSessionResponseCancel);
  } else
    completion(NSURLSessionResponseAllow);
}
- (void)URLSession:(NSURLSession *)session
          dataTask:(NSURLSessionDataTask *)task
    didReceiveData:(NSData *)data {
  if (data.length > self.limit - self.bytes.length) {
    self.failure =
        [NSError errorWithDomain:@"ExampleFiles"
                            code:2
                        userInfo:@{NSLocalizedDescriptionKey : @"Firmware exceeds expected size"}];
    [task cancel];
  } else
    [self.bytes appendData:data];
}
- (void)URLSession:(NSURLSession *)session
                          task:(NSURLSessionTask *)task
    willPerformHTTPRedirection:(NSHTTPURLResponse *)response
                    newRequest:(NSURLRequest *)request
             completionHandler:(void (^)(NSURLRequest *))completion {
  completion(nil);
}
- (void)URLSession:(NSURLSession *)session
                    task:(NSURLSessionTask *)task
    didCompleteWithError:(NSError *)error {
  if (error && !self.failure) self.failure = error;
  dispatch_semaphore_signal(self.done);
}
@end

@interface ExampleFiles : NSObject <LynxModule>
@property(nonatomic, strong) dispatch_queue_t queue;
@property(nonatomic, strong) dispatch_queue_t downloads;
@end
@implementation ExampleFiles
+ (NSString *)name {
  return @"ExampleFiles";
}
+ (NSDictionary *)methodLookup {
  return @{@"call" : @"call:argument:callback:"};
}
- (instancetype)init {
  if ((self = [super init]))
    _queue = dispatch_queue_create("org.oddrealities.files", DISPATCH_QUEUE_SERIAL);
  _downloads = dispatch_queue_create("org.oddrealities.downloads", DISPATCH_QUEUE_SERIAL);
  return self;
}
- (void)reply:(void (^)(NSString *))callback value:(id)value error:(NSString *)error {
  NSDictionary *result = error ? @{@"error" : error} : @{@"value" : value ?: NSNull.null};
  NSData *json = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
  callback([[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding]);
}
- (void)call:(NSString *)method argument:(NSString *)input callback:(void (^)(NSString *))callback {
  dispatch_async([method isEqualToString:@"firmware"] ? self.downloads : self.queue, ^{
    @try {
      NSArray *args =
          [NSJSONSerialization JSONObjectWithData:[input dataUsingEncoding:NSUTF8StringEncoding]
                                          options:0
                                            error:nil];
      if (![args isKindOfClass:NSArray.class])
        @throw [NSException exceptionWithName:@"Storage" reason:@"Invalid arguments" userInfo:nil];
      NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
      if ([method isEqualToString:@"all"]) {
        NSMutableDictionary *values = [NSMutableDictionary dictionary];
        [defaults.dictionaryRepresentation
            enumerateKeysAndObjectsUsingBlock:^(NSString *key, id obj, BOOL *stop) {
              if ([key hasPrefix:@"odd.example."] && [obj isKindOfClass:NSString.class])
                values[[key substringFromIndex:12]] = obj;
            }];
        [self reply:callback value:values error:nil];
      } else if ([method isEqualToString:@"write"] && args.count == 2) {
        NSString *key = args[0];
        NSCharacterSet *invalid = [[NSCharacterSet
            characterSetWithCharactersInString:
                @"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.-"] invertedSet];
        if (![key isKindOfClass:NSString.class] || !key.length || key.length > 100 ||
            [key rangeOfCharacterFromSet:invalid].location != NSNotFound)
          @throw [NSException exceptionWithName:@"Storage" reason:@"Invalid storage key" userInfo:nil];
        key = [@"odd.example." stringByAppendingString:key];
        if (args[1] == NSNull.null)
          [defaults removeObjectForKey:key];
        else if ([args[1] isKindOfClass:NSString.class])
          [defaults setObject:args[1] forKey:key];
        else
          @throw [NSException exceptionWithName:@"Storage"
                                         reason:@"Invalid storage value"
                                       userInfo:nil];
        [self reply:callback value:nil error:nil];
      } else if ([method isEqualToString:@"firmware"] && args.count == 3) {
        NSError *error = nil;
        NSData *data = [self firmware:args[0]
                              address:args[1]
                                 size:[args[2] unsignedIntegerValue]
                                error:&error];
        [self reply:callback
              value:[data base64EncodedStringWithOptions:0]
              error:error.localizedDescription];
      } else
        [self reply:callback value:nil error:@"Unknown file operation"];
    } @catch (NSException *exception) {
      [self reply:callback value:nil error:exception.reason];
    }
  });
}
- (NSData *)firmware:(NSString *)device
             address:(NSString *)address
                size:(NSUInteger)size
               error:(NSError **)error {
  NSString *url, *expected;
  NSUInteger expectedSize;
  if ([device isEqualToString:@"g2"]) {
    url = @"https://cdn.evenreal.co/firmware/c92706d7d1031818933b65b56f67637c.bin";
    expected = @"1d839251ef2e765e5a67c6316e7154860a2c60978ef3fa3710488d1a2c5ba5ce";
    expectedSize = 4627169;
  } else if ([device isEqualToString:@"r1"]) {
    url = @"https://cdn.evenreal.co/firmware/2101b3849ddc3569e1bc5e23b0d18b77.zip";
    expected = @"488a941ab47afc04d63863e26285fc62a02e1f566a9c62b4b42c2cc2fe0435a6";
    expectedSize = 625483;
  } else {
    if (error)
      *error = [NSError errorWithDomain:@"ExampleFiles"
                                   code:3
                               userInfo:@{NSLocalizedDescriptionKey : @"Unknown firmware device"}];
    return nil;
  }
  if (![address isEqualToString:url] || size != expectedSize) {
    if (error)
      *error = [NSError errorWithDomain:@"ExampleFiles"
                                   code:4
                               userInfo:@{NSLocalizedDescriptionKey : @"Unexpected firmware source"}];
    return nil;
  }
  NSURL *root = [NSFileManager.defaultManager URLsForDirectory:NSCachesDirectory
                                                     inDomains:NSUserDomainMask]
                    .firstObject;
  NSURL *file = [root URLByAppendingPathComponent:expected];
  NSData *data = [NSData dataWithContentsOfURL:file];
  if (data && [self valid:data size:size expected:expected]) return data;
  OddDownload *download = [OddDownload new];
  download.limit = size;
  NSURLSessionConfiguration *config = NSURLSessionConfiguration.ephemeralSessionConfiguration;
  config.timeoutIntervalForRequest = 30;
  config.timeoutIntervalForResource = 45;
  NSURLSession *session = [NSURLSession sessionWithConfiguration:config
                                                        delegate:download
                                                   delegateQueue:nil];
  NSURLSessionDataTask *task = [session dataTaskWithURL:[NSURL URLWithString:url]];
  [task resume];
  if (dispatch_semaphore_wait(download.done, dispatch_time(DISPATCH_TIME_NOW, 50 * NSEC_PER_SEC))) {
    [task cancel];
    [session invalidateAndCancel];
    if (error)
      *error = [NSError errorWithDomain:@"ExampleFiles"
                                   code:5
                               userInfo:@{NSLocalizedDescriptionKey : @"Firmware download timed out"}];
    return nil;
  }
  [session finishTasksAndInvalidate];
  if (download.failure) {
    if (error) *error = download.failure;
    return nil;
  }
  data = download.bytes;
  if (![self valid:data size:size expected:expected]) {
    if (error)
      *error = [NSError
          errorWithDomain:@"ExampleFiles"
                     code:6
                 userInfo:@{NSLocalizedDescriptionKey : @"Firmware integrity verification failed"}];
    return nil;
  }
  if (![data writeToURL:file options:NSDataWritingAtomic error:error]) return nil;
  return data;
}
- (BOOL)valid:(NSData *)data size:(NSUInteger)size expected:(NSString *)expected {
  if (data.length != size) return NO;
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256(data.bytes, (CC_LONG)data.length, digest);
  NSMutableString *hash = [NSMutableString stringWithCapacity:64];
  for (NSUInteger i = 0; i < sizeof(digest); i++) [hash appendFormat:@"%02x", digest[i]];
  return [expected isEqualToString:hash];
}
@end
