#import <AVFoundation/AVFoundation.h>
#import <Foundation/Foundation.h>
#import <Lynx/LynxModule.h>
#import "even_lc3.h"

@interface ExampleAudio : NSObject <LynxModule>
@property(nonatomic, strong) NSMutableArray *events;
@property(nonatomic, strong) NSMutableSet<NSNumber *> *handles;
@property(nonatomic, strong) AVAudioEngine *engine;
@property(nonatomic) NSUInteger sequence;
@property(nonatomic, strong) id interruption;
@end
@implementation ExampleAudio
+ (NSString *)name {
  return @"ExampleAudio";
}
+ (NSDictionary *)methodLookup {
  return @{@"call" : @"call:args:callback:"};
}
- (instancetype)init {
  if ((self = [super init])) {
    _events = [NSMutableArray array];
    _handles = [NSMutableSet set];
  }
  return self;
}
- (void)respond:(void (^)(NSString *))callback value:(id)value {
  NSData *json = [NSJSONSerialization dataWithJSONObject:value
                                                 options:NSJSONWritingFragmentsAllowed
                                                   error:nil];
  callback([[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding]);
}
- (NSDictionary *)failure:(NSString *)code {
  return @{@"ok" : @NO, @"code" : code, @"message" : code};
}
- (NSString *)permission {
  switch (AVAudioSession.sharedInstance.recordPermission) {
    case AVAudioSessionRecordPermissionGranted:
      return @"granted";
    case AVAudioSessionRecordPermissionDenied:
      return @"denied";
    default:
      return @"undetermined";
  }
}
- (void)call:(NSString *)method args:(NSString *)json callback:(void (^)(NSString *))callback {
  dispatch_async(dispatch_get_main_queue(), ^{
    NSArray *args =
        [NSJSONSerialization JSONObjectWithData:[json dataUsingEncoding:NSUTF8StringEncoding]
                                        options:0
                                          error:nil];
    if (![args isKindOfClass:NSArray.class]) {
      [self respond:callback value:[self failure:@"native_error"]];
      return;
    }
    if ([method isEqual:@"getPermission"]) {
      [self respond:callback value:@{@"ok" : @YES, @"permission" : self.permission}];
      return;
    }
    if ([method isEqual:@"requestPermission"]) {
      if (![NSBundle.mainBundle objectForInfoDictionaryKey:@"NSMicrophoneUsageDescription"]) {
        [self respond:callback value:[self failure:@"unavailable"]];
        return;
      }
      [AVAudioSession.sharedInstance requestRecordPermission:^(BOOL allowed) {
        [self respond:callback value:@{@"ok" : @YES, @"permission" : allowed ? @"granted" : @"denied"}];
      }];
      return;
    }
    if ([method isEqual:@"poll"]) {
      NSArray *batch;
      @synchronized(self.events) {
        batch = [self.events copy];
        [self.events removeAllObjects];
      }
      [self respond:callback value:batch];
      return;
    }
    if ([method isEqual:@"start"]) {
      [self respond:callback value:[self start]];
      return;
    }
    if ([method isEqual:@"stop"]) {
      BOOL running = self.engine != nil;
      [self stop];
      [self respond:callback value:@{@"wasRunning" : @(running)}];
      return;
    }
    int error = 0;
    uint32_t handle = 0;
    if ([method isEqual:@"open"] && args.count == 4) {
      even_lc3_config_t config = {
          [args[0] intValue], [args[1] intValue], [args[2] intValue], [args[3] intValue]};
      error = even_lc3_open(&config, &handle);
      if (!error) {
        [self.handles addObject:@(handle)];
        [self respond:callback value:@{@"ok" : @YES, @"handle" : @(handle)}];
        return;
      }
    } else if ([method isEqual:@"reset"] && args.count == 1)
      error = even_lc3_reset([args[0] unsignedIntValue]);
    else if ([method isEqual:@"close"] && args.count == 1) {
      handle = [args[0] unsignedIntValue];
      error = even_lc3_close(handle);
      [self.handles removeObject:@(handle)];
    } else if ([method isEqual:@"decodePacket"] && args.count == 2) {
      NSData *input = [[NSData alloc] initWithBase64EncodedString:args[1] options:0];
      even_lc3_decode_result_t decoded;
      error = input ? even_lc3_decode_packet([args[0] unsignedIntValue], input.bytes, input.length,
                                             &decoded)
                    : EVEN_LC3_ERR_INVALID_ARGUMENT;
      if (!error) {
        NSMutableArray *statuses = [NSMutableArray array];
        for (int i = 0; i < decoded.frames; i++)
          [statuses addObject:decoded.frame_status[i] == 0   ? @"ok"
                              : decoded.frame_status[i] == 1 ? @"plc"
                                                             : @"error"];
        NSString * (^b64)(const void *, NSUInteger) = ^NSString *(const void *data, NSUInteger size) {
          return [[NSData dataWithBytes:data length:size] base64EncodedStringWithOptions:0];
        };
        [self respond:callback
                value:@{
                  @"ok" : @YES,
                  @"pcmBase64" : b64(decoded.pcm, decoded.pcm_bytes),
                  @"pcmBytes" : @(decoded.pcm_bytes),
                  @"frames" : @(decoded.frames),
                  @"okFrames" : @(decoded.ok_frames),
                  @"plcFrames" : @(decoded.plc_frames),
                  @"frameStatus" : statuses,
                  @"rawBase64" : b64(decoded.raw, decoded.raw_bytes),
                  @"rawBytes" : @(decoded.raw_bytes),
                  @"streamBase64" : b64(decoded.stream, decoded.stream_bytes),
                  @"streamBytes" : @(decoded.stream_bytes),
                  @"metadataBase64" : b64(decoded.metadata, decoded.metadata_bytes),
                  @"metadataBytes" : @(decoded.metadata_bytes)
                }];
        return;
      }
    } else {
      [self respond:callback value:[self failure:@"unavailable"]];
      return;
    }
    [self respond:callback
            value:error ? [self failure:[NSString stringWithUTF8String:even_lc3_error_name(error)]]
                        : @{@"ok" : @YES}];
  });
}
- (NSDictionary *)start {
  if (self.engine) return [self failure:@"already_running"];
  if (![self.permission isEqual:@"granted"]) return [self failure:@"permission_denied"];
  NSError *error = nil;
  if (![AVAudioSession.sharedInstance setCategory:AVAudioSessionCategoryPlayAndRecord
                                             mode:AVAudioSessionModeDefault
                                          options:AVAudioSessionCategoryOptionMixWithOthers
                                            error:&error] ||
      ![AVAudioSession.sharedInstance setActive:YES error:&error])
    return [self failure:@"unavailable"];
  AVAudioEngine *engine = [AVAudioEngine new];
  AVAudioInputNode *input = engine.inputNode;
  AVAudioFormat *source = [input outputFormatForBus:0];
  AVAudioFormat *format = [[AVAudioFormat alloc] initWithCommonFormat:AVAudioPCMFormatInt16
                                                           sampleRate:16000
                                                             channels:1
                                                          interleaved:YES];
  AVAudioConverter *converter = [[AVAudioConverter alloc] initFromFormat:source toFormat:format];
  if (!converter) return [self failure:@"unavailable"];
  self.engine = engine;
  self.sequence = 0;
  __weak ExampleAudio *interrupted = self;
  self.interruption = [NSNotificationCenter.defaultCenter
      addObserverForName:AVAudioSessionInterruptionNotification
                  object:nil
                   queue:NSOperationQueue.mainQueue
              usingBlock:^(NSNotification *note) {
                if ([note.userInfo[AVAudioSessionInterruptionTypeKey] unsignedIntegerValue] !=
                    AVAudioSessionInterruptionTypeBegan)
                  return;
                ExampleAudio *strong = interrupted;
                if (!strong || !strong.engine) return;
                [strong stop];
                @synchronized(strong.events) {
                  [strong.events addObject:@{
                    @"type" : @"onEnded",
                    @"value" : @{@"code" : @"interrupted", @"message" : @"Audio session interrupted"}
                  }];
                }
              }];
  __weak ExampleAudio *weakSelf = self;
  [input
      installTapOnBus:0
           bufferSize:4096
               format:source
                block:^(AVAudioPCMBuffer *buffer, AVAudioTime *when) {
                  ExampleAudio *strong = weakSelf;
                  if (!strong) return;
                  AVAudioFrameCount capacity =
                      (AVAudioFrameCount)(buffer.frameLength * 16000.0 / source.sampleRate) + 32;
                  AVAudioPCMBuffer *output = [[AVAudioPCMBuffer alloc] initWithPCMFormat:format
                                                                           frameCapacity:capacity];
                  __block BOOL supplied = NO;
                  NSError *conversionError = nil;
                  [converter convertToBuffer:output
                                       error:&conversionError
                          withInputFromBlock:^AVAudioBuffer *(AVAudioPacketCount packets,
                                                              AVAudioConverterInputStatus *status) {
                            if (supplied) {
                              *status = AVAudioConverterInputStatus_NoDataNow;
                              return nil;
                            }
                            supplied = YES;
                            *status = AVAudioConverterInputStatus_HaveData;
                            return buffer;
                          }];
                  if (conversionError || !output.frameLength) return;
                  NSData *pcm = [NSData dataWithBytes:output.int16ChannelData[0]
                                               length:output.frameLength * 2];
                  @synchronized(strong.events) {
                    if (strong.engine != engine) return;
                    if (strong.events.count < 128)
                      [strong.events addObject:@{
                        @"type" : @"onPcm",
                        @"value" : @{
                          @"sequence" : @(strong.sequence++),
                          @"pcmBase64" : [pcm base64EncodedStringWithOptions:0]
                        }
                      }];
                    else
                      dispatch_async(dispatch_get_main_queue(), ^{
                        if (!strong.engine) return;
                        [strong stop];
                        @synchronized(strong.events) {
                          [strong.events addObject:@{
                            @"type" : @"onEnded",
                            @"value" :
                                @{@"code" : @"interrupted", @"message" : @"Audio consumer fell behind"}
                          }];
                        }
                      });
                  }
                }];
  [engine prepare];
  if (![engine startAndReturnError:&error]) {
    [self stop];
    return [self failure:@"unavailable"];
  }
  return @{@"ok" : @YES};
}
- (void)stop {
  if (self.interruption) {
    [NSNotificationCenter.defaultCenter removeObserver:self.interruption];
    self.interruption = nil;
  }
  if (self.engine) {
    AVAudioEngine *engine = self.engine;
    self.engine = nil;
    [engine.inputNode removeTapOnBus:0];
    [engine stop];
    @synchronized(self.events) {
      [self.events removeAllObjects];
    }
    [AVAudioSession.sharedInstance setActive:NO error:nil];
  }
}
- (void)destroy {
  [self stop];
  for (NSNumber *handle in self.handles) even_lc3_close(handle.unsignedIntValue);
  [self.handles removeAllObjects];
}
@end
