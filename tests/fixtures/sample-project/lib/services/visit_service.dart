class VisitService {
  final Dio dio;
  VisitService(this.dio);

  Future<void> endVisit(int id) async {
    await dio.post('/visits/$id/end');
  }
}
