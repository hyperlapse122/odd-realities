#import <Foundation/Foundation.h>
#import <Lynx/LynxModule.h>
#import <UIKit/UIKit.h>
#import <PhotosUI/PhotosUI.h>

@interface ExampleGallery : NSObject <LynxModule, UIImagePickerControllerDelegate, UINavigationControllerDelegate, PHPickerViewControllerDelegate>
@property(nonatomic, copy) void (^completion)(NSString *);
@end

@implementation ExampleGallery
+ (NSString *)name { return @"ExampleGallery"; }
+ (NSDictionary *)methodLookup { return @{@"pick": @"pick:"}; }
- (void)reply:(NSDictionary *)result {
  if (!self.completion) return;
  NSData *data = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
  void (^callback)(NSString *) = self.completion;
  self.completion = nil;
  callback([[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]);
}
- (UIViewController *)presenter {
  for (UIWindow *window in UIApplication.sharedApplication.windows) {
    if (!window.isKeyWindow) continue;
    UIViewController *controller = window.rootViewController;
    while (controller.presentedViewController) controller = controller.presentedViewController;
    return controller;
  }
  return nil;
}
- (void)pick:(void (^)(NSString *))callback {
  dispatch_async(dispatch_get_main_queue(), ^{
    if (self.completion) { callback(@"{\"error\":\"Photo picker is already open\"}"); return; }
    UIViewController *presenter = [self presenter];
    if (!presenter) { callback(@"{\"error\":\"No view controller available\"}"); return; }
    self.completion = callback;
    if (@available(iOS 14.0, *)) {
      PHPickerConfiguration *config = [PHPickerConfiguration new];
      config.filter = [PHPickerFilter imagesFilter];
      config.selectionLimit = 1;
      PHPickerViewController *picker = [[PHPickerViewController alloc] initWithConfiguration:config];
      picker.delegate = self;
      [presenter presentViewController:picker animated:YES completion:nil];
    } else if ([UIImagePickerController isSourceTypeAvailable:UIImagePickerControllerSourceTypePhotoLibrary]) {
      UIImagePickerController *picker = [UIImagePickerController new];
      picker.sourceType = UIImagePickerControllerSourceTypePhotoLibrary;
      picker.delegate = self;
      [presenter presentViewController:picker animated:YES completion:nil];
    } else {
      [self reply:@{@"error": @"Photo library is unavailable"}];
    }
  });
}
- (void)finishImage:(UIImage *)image {
  if (!image || image.size.width <= 0 || image.size.height <= 0) {
    [self reply:@{@"error": @"Could not read image"}];
    return;
  }
  CGFloat width = image.size.width * image.scale;
  CGFloat height = image.size.height * image.scale;
  CGFloat scale = MIN(1.0, MIN(576.0 / width, 256.0 / height));
  CGSize size = CGSizeMake(MAX(1, floor(width * scale)), MAX(1, floor(height * scale)));
  UIGraphicsImageRendererFormat *format = [UIGraphicsImageRendererFormat defaultFormat];
  format.scale = 1;
  UIGraphicsImageRenderer *renderer = [[UIGraphicsImageRenderer alloc] initWithSize:size format:format];
  UIImage *resized = [renderer imageWithActions:^(UIGraphicsImageRendererContext *context) {
    [image drawInRect:CGRectMake(0, 0, size.width, size.height)];
  }];
  NSData *png = UIImagePNGRepresentation(resized);
  if (!png) [self reply:@{@"error": @"PNG encoding failed"}];
  else [self reply:@{@"png": [png base64EncodedStringWithOptions:0]}];
}
- (void)picker:(PHPickerViewController *)picker didFinishPicking:(NSArray<PHPickerResult *> *)results API_AVAILABLE(ios(14.0)) {
  [picker dismissViewControllerAnimated:YES completion:nil];
  NSItemProvider *provider = results.firstObject.itemProvider;
  if (!provider) { [self reply:@{@"png": NSNull.null}]; return; }
  if (![provider canLoadObjectOfClass:UIImage.class]) { [self reply:@{@"error": @"Unsupported image format"}]; return; }
  [provider loadObjectOfClass:UIImage.class completionHandler:^(id<NSItemProviderReading> object, NSError *error) {
    dispatch_async(dispatch_get_main_queue(), ^{
      if (error) [self reply:@{@"error": error.localizedDescription}];
      else [self finishImage:(UIImage *)object];
    });
  }];
}
- (void)imagePickerControllerDidCancel:(UIImagePickerController *)picker {
  [picker dismissViewControllerAnimated:YES completion:nil];
  [self reply:@{@"png": NSNull.null}];
}
- (void)imagePickerController:(UIImagePickerController *)picker didFinishPickingMediaWithInfo:(NSDictionary<UIImagePickerControllerInfoKey,id> *)info {
  [picker dismissViewControllerAnimated:YES completion:nil];
  [self finishImage:info[UIImagePickerControllerOriginalImage]];
}
@end
